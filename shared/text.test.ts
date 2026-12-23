import { describe, expect, test } from "bun:test";
import { decimal, htmlToText } from "./text";

const symbol = (c: string) => `<span style='font-family:Symbol'>${c}</span>`;

describe("the text of a leaflet keeps what its layout means", () => {
  test("a power of ten is not glued to its base", () => {
    expect(htmlToText("PNN 1,5 x 10<sup>9</sup>/L")).toBe("PNN 1,5 x 10⁹/L");
    expect(htmlToText("10</b><b><sup><span style='font-size:11.0pt'>9</span></sup>/L")).toBe(
      "10⁹/L",
    );
    expect(htmlToText("10<sup>-7</sup> mol, 2<sup>ème</sup> jour")).toBe("10⁻⁷ mol, 2ème jour");
  });

  test("the Symbol font's characters read as they are printed", () => {
    expect(htmlToText(`Très fréquent (${symbol("³")} 1/10)`)).toBe("Très fréquent (≥ 1/10)");
    expect(htmlToText(`créatinine ${symbol("&#163;")} 50 ml/min`)).toBe("créatinine ≤ 50 ml/min");
    expect(htmlToText(`25 ${symbol("m")}g`)).toBe("25 µg");
    expect(htmlToText(`${symbol("·         ")}nausées`)).toBe("• nausées");
    expect(htmlToText("50 mm<sup>3</sup> ; 5 £")).toBe("50 mm³ ; 5 £");
  });

  test("a bare < of the text is not the start of a tag", () => {
    expect(htmlToText("<p>clairance < 30 ml/min</p>")).toBe("clairance < 30 ml/min");
    expect(htmlToText(`≥1/100 et ${symbol("<")}1/10`)).toBe("≥1/100 et <1/10");
    expect(htmlToText("a<!-- hidden -->b")).toBe("ab");
  });

  test("two cells of a table stay two values", () => {
    expect(htmlToText("<tr><td>10</td><td>20</td></tr>")).toBe("10 20");
  });
});

test("a price of a thousand euros or more is read", () => {
  expect(decimal("1,466,29")).toBe(1466.29);
  expect(decimal("24,34")).toBe(24.34);
  expect(decimal("1 234,5")).toBe(1234.5);
  expect(decimal("")).toBeUndefined();
});
