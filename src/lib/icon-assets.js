function rankIconPaths(paths) {
  const score = (path) => {
    const lower = path.toLowerCase();
    return (lower.startsWith("assets/") ? 0 : 10)
      + (lower.endsWith("/icon.png") ? 0 : lower.endsWith("/app-icon.png") ? 1 : 2);
  };
  return [...new Set(paths.filter((path) => typeof path === "string"
    && /(^|\/)assets\/[^/]*icon\.png$/i.test(path)
    && !path.split("/").some((part) => part === "." || part === "..")))]
    .sort((a, b) => score(a) - score(b) || a.localeCompare(b))
    .slice(0, 5);
}

module.exports = { rankIconPaths };
