import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import { parseInstall } from "../../scripts/check-install.mjs";

const page = (...codes: string[]) =>
  `<p class="install-alt micro dim">${codes.map((c) => `<code>${c}</code>`).join(" or ")}</p>`;
const url = (v: string) => `https://github.com/mazze93/stratum/releases/download/v${v}/stratum-v${v}.tar.gz`;

describe("advertised install command", () => {
  it("accepts the signed release bundle", () => {
    expect(parseInstall(page(`curl -fLO ${url("1.2.3")} &amp;&amp; npm i -g ./stratum-v1.2.3.tar.gz`))).toEqual({
      url: url("1.2.3"),
      version: "1.2.3",
      file: "stratum-v1.2.3.tar.gz",
    });
  });

  it.each([
    ["an unpublished npm package", "npm i -g @stratum-ledger/cli"],
    ["an unreachable tap", "brew install mazze93/tap/stratum"],
    ["a direct URL install, which npm 12 refuses", `npm i -g ${url("1.2.3")}`],
    ["a mismatched filename", `curl -fLO ${url("1.2.3")} &amp;&amp; npm i -g ./stratum-v1.2.4.tar.gz`],
    ["another host", "curl -fLO https://example.com/stratum-v1.2.3.tar.gz &amp;&amp; npm i -g ./stratum-v1.2.3.tar.gz"],
  ])("refuses %s", (_name, command) => {
    expect(() => parseInstall(page(command))).toThrow(/unsupported install command/);
  });

  it("refuses a page with no command, or several", () => {
    expect(() => parseInstall("<p></p>")).toThrow(/no .install-alt block/);
    expect(() => parseInstall(page("a", "b"))).toThrow(/expected 1/);
  });
});
