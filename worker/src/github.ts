import { Buffer } from "node:buffer";
import {
  compareItemsByDateAsc,
  compareNotesByDateDesc,
  compareWeeklyClasses
} from "./jalali";
import type { SiteData } from "./types";

const GITHUB_API_BASE = "https://api.github.com";
const SITE_DATA_PATH = "data/site-data.json";

function encodeGitHubPath(filePath: string): string {
  return filePath
    .split("/")
    .filter(Boolean)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function githubHeaders(env: Env): HeadersInit {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    "User-Agent": "university-portal-telegram-bot",
    "X-GitHub-Api-Version": "2022-11-28",
    "Content-Type": "application/json"
  };
}

function emptySiteData(): SiteData {
  return {
    updatedAt: new Date().toISOString(),
    notes: [],
    classes: [],
    makeups: []
  };
}

interface GitHubContentResponse {
  sha: string;
  content?: string;
}

export async function getSiteData(
  env: Env
): Promise<{ data: SiteData; sha: string | null }> {
  const branch = env.GITHUB_BRANCH || "main";
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(
    env.GITHUB_REPO
  )}/contents/${encodeGitHubPath(SITE_DATA_PATH)}?ref=${encodeURIComponent(branch)}`;

  const response = await fetch(url, { headers: githubHeaders(env) });

  if (response.status === 404) {
    return { data: emptySiteData(), sha: null };
  }

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub GET site-data failed (${response.status}): ${body}`);
  }

  const json = (await response.json()) as GitHubContentResponse;
  const decoded = json.content
    ? Buffer.from(json.content.replace(/\n/g, ""), "base64").toString("utf8")
    : "";

  if (!decoded.trim()) {
    return { data: emptySiteData(), sha: json.sha };
  }

  const parsed = JSON.parse(decoded) as Partial<SiteData>;
  const data: SiteData = {
    updatedAt: parsed.updatedAt || new Date().toISOString(),
    notes: Array.isArray(parsed.notes) ? parsed.notes : [],
    classes: Array.isArray(parsed.classes) ? parsed.classes : [],
    makeups: Array.isArray(parsed.makeups) ? parsed.makeups : []
  };

  return { data, sha: json.sha };
}

export async function updateSiteData(
  env: Env,
  mutator: (data: SiteData) => void,
  commitMessage: string
): Promise<SiteData> {
  const branch = env.GITHUB_BRANCH || "main";
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(
    env.GITHUB_REPO
  )}/contents/${encodeGitHubPath(SITE_DATA_PATH)}`;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data, sha } = await getSiteData(env);
    mutator(data);

    data.updatedAt = new Date().toISOString();
    data.notes.sort(compareNotesByDateDesc);
    data.classes.sort(compareWeeklyClasses);
    data.makeups.sort(compareItemsByDateAsc);

    const contentBase64 = Buffer.from(JSON.stringify(data, null, 2) + "\n", "utf8").toString(
      "base64"
    );

    const putResponse = await fetch(url, {
      method: "PUT",
      headers: githubHeaders(env),
      body: JSON.stringify({
        message: commitMessage,
        content: contentBase64,
        branch,
        ...(sha ? { sha } : {})
      })
    });

    if (putResponse.status === 409 && attempt < 2) {
      continue;
    }

    if (!putResponse.ok) {
      const body = await putResponse.text();
      throw new Error(`GitHub PUT site-data failed (${putResponse.status}): ${body}`);
    }

    return data;
  }

  throw new Error("GitHub PUT site-data conflict after retries");
}

export async function uploadBinaryFileToRepo(
  env: Env,
  repoPath: string,
  bytes: Uint8Array,
  commitMessage: string
): Promise<void> {
  const branch = env.GITHUB_BRANCH || "main";
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(
    env.GITHUB_REPO
  )}/contents/${encodeGitHubPath(repoPath)}`;

  const contentBase64 = Buffer.from(bytes).toString("base64");

  const response = await fetch(url, {
    method: "PUT",
    headers: githubHeaders(env),
    body: JSON.stringify({
      message: commitMessage,
      content: contentBase64,
      branch
    })
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub upload file failed (${response.status}): ${body}`);
  }
}

export async function deleteFileFromRepo(
  env: Env,
  repoPath: string,
  commitMessage: string
): Promise<void> {
  const branch = env.GITHUB_BRANCH || "main";
  const baseUrl = `${GITHUB_API_BASE}/repos/${encodeURIComponent(
    env.GITHUB_OWNER
  )}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${encodeGitHubPath(repoPath)}`;

  const getRes = await fetch(`${baseUrl}?ref=${encodeURIComponent(branch)}`, {
    headers: githubHeaders(env)
  });

  if (getRes.status === 404) {
    return;
  }
  if (!getRes.ok) {
    const body = await getRes.text();
    throw new Error(`GitHub GET file sha failed (${getRes.status}): ${body}`);
  }

  const info = (await getRes.json()) as GitHubContentResponse;

  const delRes = await fetch(baseUrl, {
    method: "DELETE",
    headers: githubHeaders(env),
    body: JSON.stringify({
      message: commitMessage,
      sha: info.sha,
      branch
    })
  });

  if (!delRes.ok && delRes.status !== 404) {
    const body = await delRes.text();
    throw new Error(`GitHub DELETE file failed (${delRes.status}): ${body}`);
  }
}
