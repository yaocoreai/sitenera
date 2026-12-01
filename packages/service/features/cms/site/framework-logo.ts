const defaultFrameworkLogoColor = "#000000";

export const frameworkLogoSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1224 1064" role="img" aria-label="Sitenera logo">
<title>Sitenera logo</title>
<defs>
  <path id="brow" d="M612 72 C510 72 427 103 342 141 C282 168 230 151 177 117 C135 90 94 117 94 162 C94 220 162 294 260 294 L369 294 C453 294 515 330 555 391 C572 417 592 428 612 428 Z"/>
  <path id="face" d="M164 320 C166 317 168 317 172 319 C190 327 211 333 229 336 C245 339 251 354 238 367 C191 400 168 453 168 511 C168 632 262 724 379 724 C430 724 471 706 505 682 C519 672 532 674 539 691 C552 725 576 771 612 771 L612 991 L447 991 C213 991 73 837 73 613 C73 502 104 415 160 323 C161 321 162 320 164 320 Z"/>
</defs>
<style>g { fill: #000000; }</style>
<g>
  <use href="#brow"/><use href="#brow" transform="translate(1224 0) scale(-1 1)"/>
  <use href="#face"/><use href="#face" transform="translate(1224 0) scale(-1 1)"/>
  <circle cx="378.5" cy="510.5" r="95"/><circle cx="845.5" cy="510.5" r="95"/>
  <path d="M580 555 H644 C655 555 661 564 655 575 L623 632 C618 641 606 641 601 632 L569 575 C563 564 569 555 580 555 Z"/>
</g>
</svg>
`;

export function frameworkLogo(color?: string) {
  const fill = frameworkLogoFill(color);
  const body = fill === defaultFrameworkLogoColor
    ? frameworkLogoSvg
    : frameworkLogoSvg.replaceAll("fill: #000000", `fill: ${fill}`);
  const etag = fill === defaultFrameworkLogoColor ? '"framework"' : `"framework-${fill.slice(1)}"`;
  return { body, etag };
}

function frameworkLogoFill(color?: string) {
  if (color === undefined) return defaultFrameworkLogoColor;
  const hex = color.startsWith("#") ? color.slice(1) : color;
  if (!/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(hex)) throw new Error("Invalid framework logo color");
  const digits = hex.length === 3 ? [...hex].map((item) => `${item}${item}`).join("") : hex;
  return `#${digits.toLowerCase()}`;
}
