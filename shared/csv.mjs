export function csvLine(values) {
  return values.map(value => {
    const text = /^[\t\r\n]|^\s*[=+@-]/.test(value) ? "'" + value : value;
    return '"' + text.replaceAll('"', '""') + '"';
  }).join(',') + '\r\n';
}
