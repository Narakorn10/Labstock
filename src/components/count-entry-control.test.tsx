import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CountEntryControl from "./count-entry-control";

const html = (actual: number | "", target = 8) => renderToStaticMarkup(
  <CountEntryControl itemId="R1" name="GLUCOSE" unit="กล่อง" target={target} actual={actual} onChange={() => undefined} onEnter={() => undefined} />,
);

describe("CountEntryControl", () => {
  it("is a text box, so the mouse wheel cannot change a count", () => {
    expect(html(5)).toContain('type="text"');
    expect(html(5)).toContain('data-count-input="R1"');
  });
  it("offers the target in one tap, except when there is no target", () => {
    expect(html("")).toContain("ครบตามเป้า");
    expect(html("", 0)).not.toContain("ครบตามเป้า");
  });
  it("warns above the target without blocking", () => {
    expect(html(80)).toContain("เกินเป้า 72 กล่อง ตรวจอีกครั้ง");
    expect(html(8)).not.toContain("เกินเป้า");
    expect(html(3, 0)).not.toContain("เกินเป้า");
  });
});
