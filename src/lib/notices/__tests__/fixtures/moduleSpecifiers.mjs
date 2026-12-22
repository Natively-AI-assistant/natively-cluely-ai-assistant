// Test helper: the modules a source file loads, for the purity tests.

/**
 * Every module a source file loads: static imports and re-exports (one line or
 * many), bare `import '…'`, dynamic `import(…)` and `require(…)`. Comments are
 * removed first, so a comment can neither hide nor fake an import.
 */
export function moduleSpecifiers(src) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/[^\n]*/g, '$1');
  const out = [];
  const patterns = [
    /\b(?:import|export)\s[^'"`;]*?\bfrom\s*(['"`])([^'"`]+)\1/g,
    /\bimport\s*(['"`])([^'"`]+)\1/g,
    /\bimport\s*\(\s*(['"`])([^'"`]+)\1/g,
    /\brequire\s*\(\s*(['"`])([^'"`]+)\1/g,
  ];
  for (const re of patterns) for (const m of code.matchAll(re)) out.push(m[2]);
  // a dynamic import or require of anything but a plain string is refused outright
  if (/\bimport\s*\(\s*[^'"`\s]/.test(code) || /\brequire\s*\(\s*[^'"`\s]/.test(code)) out.push('<computed>');
  return out;
}
