import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import CountEntryControl, { fullTap } from "./count-entry-control";

const html = (actual: number | "", target = 8) => renderToStaticMarkup(
  <CountEntryControl itemId="R1" name="GLUCOSE" unit="กล่อง" target={target} actual={actual} onChange={() => undefined} onEnter={() => undefined} />,
);

describe("CountEntryControl", () => {
  it("is a text box, so the mouse wheel cannot change a count", () => {
    expect(html(5)).toContain('type="text"');
    expect(html(5)).toContain('data-count-input="R1"');
  });
  it("offers the full amount in plain words, only while nothing is counted yet", () => {
    expect(html("")).toContain("มีครบ 8 กล่อง");
    expect(html("", 0)).not.toContain("มีครบ");
    expect(html(3)).not.toContain("มีครบ");
    expect(html(0)).not.toContain("มีครบ");
  });
  it("needs a second, separate tap", () => {
    expect(fullTap(null, 1000)).toEqual({ armedAt: 1000, fill: false });
    expect(fullTap(1000, 1200)).toEqual({ armedAt: 1000, fill: false }); // a double tap by accident
    expect(fullTap(1000, 1600)).toEqual({ armedAt: null, fill: true });
    expect(fullTap(1000, 6000)).toEqual({ armedAt: 6000, fill: false }); // the question has expired
  });
  it("warns above the target without blocking", () => {
    expect(html(80)).toContain("เกินเป้า 72 กล่อง ตรวจอีกครั้ง");
    expect(html(8)).not.toContain("เกินเป้า");
    expect(html(3, 0)).not.toContain("เกินเป้า");
  });
});
