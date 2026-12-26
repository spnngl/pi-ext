import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { it } from "node:test";
import {
  badRequest,
  mockAnthropic,
  startSession,
  streamedReply,
  textBlock,
  toolCall,
  useAgentDir,
} from "./fake-anthropic.ts";

const agentDir = useAgentDir();
const base64 = (text: string) => Buffer.from(text).toString("base64");

it("read_pdf attaches the PDFs Anthropic accepts to every later request", async () => {
  await writeFile(join(agentDir.path, "a.pdf"), "A");
  await writeFile(join(agentDir.path, "b.pdf"), "B");
  await writeFile(join(agentDir.path, "locked.pdf"), "locked");
  await writeFile(join(agentDir.path, "huge.pdf"), "huge");

  /** The base64 PDFs of each token count, and the tool results of each prompt request. */
  const counted: (string | undefined)[][] = [];
  const sent: unknown[][] = [];
  let names: string[] = [];
  mockAnthropic(({ model, messages }, url) => {
    const blocks = messages.flatMap(({ content }) => (typeof content === "string" ? [] : content));
    if (url.endsWith("/count_tokens")) {
      const pdfs = blocks.map(({ source }) => source?.data);
      counted.push(pdfs);
      if (pdfs.includes(base64("locked"))) return badRequest("The PDF specified is password protected.");
      return Response.json({ input_tokens: pdfs.includes(base64("huge")) ? 900_000 : pdfs.length * 100 });
    }
    sent.push(blocks.filter(({ type }) => type === "tool_result"));
    const calls = names.map((name) => toolCall(`toolu_${name}`, "read_pdf", { path: `${name}.pdf` }));
    names = [];
    return streamedReply(model, calls.length ? calls : [textBlock("ok")]);
  });
  const { session } = await startSession(agentDir.path);

  const attached = (name: string, text: string) => ({
    type: "tool_result",
    tool_use_id: `toolu_${name}`,
    content: [
      { type: "text", text: `${name}.pdf is attached (100 tokens).` },
      { type: "document", source: { type: "base64", media_type: "application/pdf", data: base64(text) } },
    ],
  });
  const both = [attached("a", "A"), attached("b", "B")];

  names = ["a", "b"];
  await session.prompt("read both");
  assert.deepEqual(counted, [[base64("A")], [base64("A"), base64("B")]]);
  assert.partialDeepStrictEqual(sent.at(-1), both);

  names = ["locked", "huge", "missing"];
  await session.prompt("read the bad ones");
  const [, , locked, huge, missing] = sent.at(-1) ?? [];
  assert.partialDeepStrictEqual(sent.at(-1)?.slice(0, 2), both);
  assert.partialDeepStrictEqual(locked, { is_error: true, content: "The PDF specified is password protected." });
  assert.match(JSON.stringify(huge), /899800 tokens, over half of the/);
  assert.match(JSON.stringify(missing), /ENOENT/);
  session.dispose();
});
