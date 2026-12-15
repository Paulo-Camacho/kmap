// Shared by the idle keyboard preview and the README. These are the outlines
// of Iosevka Nerd Font Mono Semibold at 49 units, centered on a 100-unit key.
const letters = {
  K: "M76 0L76 735L176 735L176 419L343 735L454 735L265 401L454 0L346 0L211 305L176 243L176 0L76 0Z",
  m: "M44 0L44 520L134 520L134 473Q138 484 145 494Q152 505 161 512Q171 520 183 524Q195 528 207 528Q222 528 236 522Q251 516 261 505Q271 494 277 480Q284 466 288 451Q291 466 297 480Q304 494 314 505Q325 516 339 522Q353 528 368 528Q384 528 398 521Q413 515 423 503Q434 491 440 476Q446 462 449 446Q453 431 454 415Q456 400 456 384L456 0L366 0L366 384Q366 395 365 405Q364 415 360 425Q357 435 349 442Q341 450 331 450Q320 450 312 442Q304 435 300 425Q297 415 296 405Q295 395 295 384L295 0L205 0L205 384Q205 395 204 405Q203 415 199 425Q196 435 188 442Q180 450 169 450Q159 450 151 442Q143 435 139 425Q136 415 135 405Q134 395 134 384L134 0L44 0Z",
  a: "M440 0L340 0L340 83Q331 63 318 45Q305 27 286 14Q268 2 246 -3Q225 -8 203 -8Q173 -8 143 1Q114 10 92 31Q71 52 61 81Q52 110 52 140Q52 167 58 192Q65 218 80 239Q96 260 118 275Q141 290 165 298Q190 307 216 310Q243 313 269 313L340 313L340 353Q340 371 334 388Q328 406 315 418Q302 430 284 435Q267 440 249 440Q233 440 217 437Q201 434 187 425Q174 416 166 401Q158 387 158 370L158 368L58 368L58 373Q58 396 65 418Q72 441 85 460Q98 479 117 492Q137 506 158 514Q180 522 203 525Q226 528 249 528Q273 528 297 524Q322 521 344 511Q367 501 386 485Q405 469 417 447Q430 426 435 402Q440 378 440 353L440 0ZM340 180L340 225L269 225Q256 225 243 224Q230 223 217 220Q205 217 193 211Q181 206 171 197Q162 188 157 175Q152 163 152 150Q152 134 160 119Q168 104 182 95Q196 86 212 83Q229 80 245 80Q265 80 284 86Q303 93 316 107Q329 122 334 141Q340 160 340 180Z",
  p: "M60 -215L60 520L160 520L160 427Q168 449 180 468Q193 487 211 501Q229 515 251 521Q274 528 296 528Q321 528 344 520Q368 513 386 497Q404 482 416 460Q429 439 436 416Q443 393 445 368Q448 344 448 320L448 200Q448 176 445 151Q443 127 436 104Q429 81 416 59Q404 38 386 22Q368 7 344 0Q321 -8 296 -8Q274 -8 251 -1Q229 5 211 19Q193 33 180 52Q168 71 160 93L160 -215L60 -215ZM160 320L160 200Q160 178 164 156Q169 135 181 117Q193 99 212 89Q232 80 254 80Q276 80 295 89Q315 99 327 117Q339 135 343 156Q348 178 348 200L348 320Q348 342 343 363Q339 385 327 403Q315 421 295 430Q276 440 254 440Q232 440 212 430Q193 421 181 403Q169 385 164 363Q160 342 160 320Z",
};

export function keycap({ width, height }, label = "") {
  const size = `width="${width - 10}" height="${height - 16}" rx="14"`;
  const face = label ? ' class="mark" fill="#e1eefc" stroke="#779ac3"' : "";
  const glyph = label
    ? `<path class="legend" fill="#1a5fb4" stroke="none" transform="translate(37.75 63) scale(.049 -.049)" d="${letters[label]}"/>`
    : "";
  return `<rect class="base" x="5" y="11" ${size}/>
    <rect x="5" y="5" ${size}${face}/>${glyph}`;
}

// Keep the click target the full size of the key. The SVG contains the
// spacing, rounded face and lower edge, just as it does in the preview.
export function keycapArt(width, height) {
  return `<svg class="keycap" viewBox="0 0 ${width} ${height}" aria-hidden="true">${keycap({ width, height })}</svg>`;
}

export const brand = "Kmap";

export function logoSvg() {
  const keys = Array.from(brand, (label, i) =>
    `  <g transform="translate(${i * 100} 0)">${keycap({ width: 100, height: 100 }, label)}</g>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="100" viewBox="0 0 400 100" fill="#d0d0d0" stroke="#aaa9ad" stroke-width="3">
  <title>${brand}</title>
${keys.join("\n")}
</svg>
`;
}

// Place the entire exported logo in the middle of the second row.
export function keyboardPreview() {
  const rows = [
    Array(12).fill(1),
    [1, 1, 1, 1, brand, 1, 1, 1, 1],
    [1.75, ...Array(8).fill(1), 2.25],
    [1.25, 1.25, 1.25, 4.5, 1.25, 1.25, 1.25],
  ];
  return rows.map((row, index) => {
    let x = 0;
    return row.map(item => {
      const width = (item === brand ? brand.length : item) * 100;
      const content = item === brand ? logoSvg() : keycap({ width, height: 100 });
      const group = `<g transform="translate(${x} ${index * 100})">${content}</g>`;
      x += width;
      return group;
    }).join("");
  }).join("");
}
