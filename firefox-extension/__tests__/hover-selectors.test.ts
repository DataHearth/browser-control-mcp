import { followAttribute, splitForCopy } from "../hover-selectors";

const EITHER = ":is(:hover, [x])";
const LINK = ":where(:any-link)";

describe("followAttribute", () => {
  it.each([
    ["a:hover > b, c:focus", `a${EITHER} > b, c:focus`],
    ["a:HOVER:hover::before", `a${EITHER}${EITHER}::before`],
    ["a:not(:hover, .b)", `a:not(${EITHER}, .b)`],
    [
      ":host(:hover) ::slotted(:hover)",
      `:host(${EITHER}) ::slotted(${EITHER})`,
    ],
    [".hover\\:underline:hover", `.hover\\:underline${EITHER}`],
    [".\\31 0\\:hover:hover", `.\\31 0\\:hover${EITHER}`],
    ['[a=":hover"]:hover', `[a=":hover"]${EITHER}`],
    ['[a="\\":hover"]', '[a="\\":hover"]'],
    ["[a=':hover']", "[a=':hover']"],
    [
      "a:hover-x, a:hoverable, a:hover\\:b",
      "a:hover-x, a:hoverable, a:hover\\:b",
    ],
    ["a::hover", "a::hover"],
  ])("should adapt %s", (selector, expected) => {
    expect(followAttribute(selector, "x", false)).toBe(expected);
  });

  it.each([
    [":hover", `${LINK}${EITHER}`],
    ["p > :hover, *:hover", `p > ${LINK}${EITHER}, *${LINK}${EITHER}`],
    ["a:hover :hover b", `a${EITHER} ${LINK}${EITHER} b`],
    ["a:not(:hover), :hover.b", `a:not(${EITHER}), ${EITHER}.b`],
  ])("should keep %s to the links in the old mode", (selector, expected) => {
    expect(followAttribute(selector, "x", true)).toBe(expected);
  });
});

describe("splitForCopy", () => {
  it.each([
    [
      "a:hover, b",
      [
        ["a[x]", true],
        ["b", false],
      ],
    ],
    ["a:hover b:not(:hover)", [[`a[x] b:not(${EITHER})`, true]]],
    // Always there but under the pointer, where a copy would add nothing
    ["a:not(:hover)", [[`a:not(${EITHER})`, false]]],
    [":is(a, b):hover c", [[":is(a, b)[x] c", true]]],
    [":is(a:hover, b:hover) c", [[":is(a[x], b[x]) c", true]]],
    [":is(a:hover, b) c", [[":is(a[x], b) c", false]]],
    [":is(a, b:hover) c", [[":is(a, b[x]) c", false]]],
    [
      '.a\\,b\\(:hover, [c=",("]',
      [
        [".a\\,b\\([x]", true],
        ['[c=",("]', false],
      ],
    ],
  ] as [string, [string, boolean][]][])("should split %s", (list, expected) => {
    expect(
      splitForCopy(list, "x").map(({ selector, needsHover }) => [
        selector,
        needsHover,
      ])
    ).toEqual(expected);
  });
});
