// `ocean adopt <url>` takes a link to a public GitHub repository and nothing else. The owner and
// repo names become folder names under bridge/adopted/ and 05-knowledge/repos/, so they are
// checked here once, strictly, and every later path is built from the checked values.
export type RepoRef = {
  owner: string;
  repo: string;
  // What the clone is made from. Always https://github.com/<owner>/<repo>.git for a parsed URL.
  cloneUrl: string;
  // The folder and note name: <owner>__<repo>, lower case (macOS folders ignore case, so two
  // spellings of one repo must land in one place).
  slug: string;
};

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;

export function parseGithubUrl(input: string): RepoRef {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(
      `not a URL: ${JSON.stringify(text.slice(0, 80))}. Use https://github.com/<owner>/<repo>`,
    );
  }
  if (url.protocol !== "https:")
    throw new Error("only https:// GitHub links are accepted");
  if (url.hostname !== "github.com" && url.hostname !== "www.github.com")
    throw new Error("only github.com repositories can be adopted");
  if (url.username || url.password || url.port || url.search || url.hash)
    throw new Error(
      "the link must be plain https://github.com/<owner>/<repo>, without credentials, a port, a query or a fragment",
    );
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length !== 2)
    throw new Error(
      "the link must name a repository: https://github.com/<owner>/<repo> (a branch, tag or folder link is not accepted yet; Ocean adopts the default branch)",
    );
  const owner = parts[0];
  const repo = parts[1].replace(/\.git$/i, "");
  if (!OWNER.test(owner)) throw new Error(`invalid GitHub owner: ${owner}`);
  if (!REPO.test(repo) || repo === "." || repo === ".." || repo.includes(".."))
    throw new Error(`invalid GitHub repository name: ${repo}`);
  const slug = `${owner}__${repo}`.toLowerCase();
  return {
    owner,
    repo,
    cloneUrl: `https://github.com/${owner}/${repo}.git`,
    slug,
  };
}
