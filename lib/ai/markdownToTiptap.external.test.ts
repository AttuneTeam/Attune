import { markdownToTiptapJson } from "./markdownToTiptap";
import { extractPlainText } from "./prompts";

/** Text from outside the app, such as Fathom summaries, is not always tidy. */
describe("markdownToTiptapJson with external text", () => {
  it("reads Windows line endings like any others", () => {
    expect(markdownToTiptapJson("## Topics\r\n- Roadmap\r\n\r\nDone")).toEqual(
      markdownToTiptapJson("## Topics\n- Roadmap\n\nDone"),
    );
  });

  it("gets past an empty heading", () => {
    expect(extractPlainText(markdownToTiptapJson("Before\n## \nAfter"))).toMatch(
      /^Before\n[\s\S]*After$/,
    );
  });

  it("creates no empty text nodes, which the editor refuses to open", () => {
    expect(JSON.stringify(markdownToTiptapJson("- \n- item"))).not.toContain('"text":""');
  });
});
