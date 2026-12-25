import { createHashMark, HiddenMarks } from "../hidden-marks";
import { maskText } from "../redaction";

const ID = "3fa85f64-5717-4562-b3fc-2c963f66afa6";
const OTHER = "4fa85f64-5717-4562-b3fc-2c963f66afa6";

it("numbers the values by order, the same for the same value", () => {
  const { mark } = new HiddenMarks();
  expect([ID, OTHER, ID].map(mark)).toEqual([
    "(hidden#1)",
    "(hidden#2)",
    "(hidden#1)",
  ]);
});

it("gives the console the numbers of the requests", () => {
  const marks = new HiddenMarks();
  marks.mark(OTHER);
  marks.mark(ID);
  const text = maskText(`no user ${ID}`, createHashMark(HiddenMarks.key));
  expect(text).not.toContain(ID);
  expect(marks.resolve(text)).toBe("no user (hidden#2)");
});

it("starts again for another tab", () => {
  new HiddenMarks().mark(ID);
  expect(new HiddenMarks().mark(OTHER)).toBe("(hidden#1)");
});

it("depends on the key", () =>
  expect(createHashMark([1, 2])(ID)).not.toBe(createHashMark([1, 3])(ID)));

it("does not let a page write a hash", () =>
  expect(maskText("\ufdd2ab-cd\ufdd3", createHashMark([1, 2]))).toBe(
    "\ufffdab-cd\ufffd"
  ));

it("stops to number the values of a page that floods it", () => {
  const { mark } = new HiddenMarks();
  for (let count = 0; count < 10_000; count++) {
    mark(`${ID}${count}`);
  }
  expect(mark(OTHER)).toBe("(hidden)");
  expect(mark(`${ID}7`)).toBe("(hidden#8)");
});
