/** Replace named HTML-comment blocks while preserving surrounding lines. */
export function regenerateBlocks(content, {
  path, prefix, label = prefix, render, required, fenced, claimPattern,
}) {
  const newline = content.includes('\r\n') ? '\r\n' : '\n';
  const marker = `<!-- ${prefix}:`;
  const beginMarker = new RegExp(`^${marker}begin ([a-z-]+) -->$`);
  const endMarker = `${marker}end -->`;
  const output = [];
  const found = [];
  let active;
  for (const [i, line] of content.split(/\r?\n/).entries()) {
    if (fenced?.has(i + 1)) {
      if (!active) output.push(line);
      continue;
    }
    const begin = beginMarker.exec(line);
    if (begin) {
      if (active) throw new Error(`${path}: nested ${label} block`);
      active = begin[1];
      found.push(active);
      output.push(line, render(active));
    } else if (line === endMarker) {
      if (!active) throw new Error(`${path}: unmatched ${label} end`);
      active = undefined;
      output.push(line);
    } else {
      if (line.includes(marker) && !claimPattern?.test(line)) {
        throw new Error(`${path}: malformed ${label} marker`);
      }
      if (!active) output.push(line);
    }
  }
  if (active) throw new Error(`${path}: unclosed ${label} block`);
  const need = required?.[path];
  if (need && found.filter((name) => name === need).length !== 1) {
    throw new Error(`${path}: expected exactly one ${need} ${label} block`);
  }
  return output.join('\n').replaceAll('\n', newline);
}
