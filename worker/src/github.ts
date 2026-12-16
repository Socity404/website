import { Buffer } from "node:buffer";
import {
  compareAnnouncements,
  compareItemsByDateAsc,
  compareNotesByDateDesc,
  compareWeeklyClasses
} from "./jalali";
import type { PendingFileBlob, SiteData } from "./types";

const GITHUB_API_BASE = "https://api.github.com";
const SITE_DATA_PATH = "data/site-data.json";
const BASE64_CHUNK_BYTES = 3 * 1024 * 1024; // Multiple of 3 bytes for clean chunked base64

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
    makeups: [],
    announcements: []
  };
}

interface GitHubContentResponse {
  sha: string;
  content?: string;
}

interface GitRefResponse {
  object: { sha: string };
}

interface GitCommitResponse {
  sha: string;
  tree: { sha: string };
}

interface GitBlobResponse {
  sha: string;
}

interface GitTreeResponse {
  sha: string;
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
    makeups: Array.isArray(parsed.makeups) ? parsed.makeups : [],
    announcements: Array.isArray(parsed.announcements) ? parsed.announcements : []
  };

  return { data, sha: json.sha };
}

export async function createGitBlobFromBase64Chunks(
  env: Env,
  base64Chunks: string[]
): Promise<string> {
  const url = `${GITHUB_API_BASE}/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(
    env.GITHUB_REPO
  )}/git/blobs`;

  const payload = new Blob(['{"encoding":"base64","content":"', ...base64Chunks, '"}'], {
    type: "application/json"
  });

  const response = await fetch(url, {
    method: "POST",
    headers: githubHeaders(env),
    body: payload
  });

  if (!response.ok) {
    const body = await response.text();
    throw new Error(`GitHub POST git/blobs failed (${response.status}): ${body}`);
  }

  const result = (await response.json()) as GitBlobResponse;
  return result.sha;
}

export async function createGitBlobFromBytes(
  env: Env,
  bytes: Uint8Array
): Promise<string> {
  const chunks: string[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += BASE64_CHUNK_BYTES) {
    const slice = bytes.subarray(offset, Math.min(offset + BASE64_CHUNK_BYTES, bytes.byteLength));
    chunks.push(Buffer.from(slice).toString("base64"));
  }
  return createGitBlobFromBase64Chunks(env, chunks);
}

export async function commitSiteChanges(
  env: Env,
  mutator: (data: SiteData) => void,
  pendingBlobs: PendingFileBlob[],
  commitMessage: string
): Promise<SiteData> {
  const branch = env.GITHUB_BRANCH || "main";
  const repoBase = `${GITHUB_API_BASE}/repos/${encodeURIComponent(
    env.GITHUB_OWNER
  )}/${encodeURIComponent(env.GITHUB_REPO)}`;

  for (let attempt = 0; attempt < 3; attempt += 1) {
    const refRes = await fetch(`${repoBase}/git/ref/heads/${encodeURIComponent(branch)}`, {
      headers: githubHeaders(env)
    });
    if (!refRes.ok) {
      const body = await refRes.text();
      throw new Error(`GitHub GET ref failed (${refRes.status}): ${body}`);
    }
    const ref = (await refRes.json()) as GitRefResponse;
    const headCommitSha = ref.object.sha;

    const commitRes = await fetch(`${repoBase}/git/commits/${headCommitSha}`, {
      headers: githubHeaders(env)
    });
    if (!commitRes.ok) {
      const body = await commitRes.text();
      throw new Error(`GitHub GET commit failed (${commitRes.status}): ${body}`);
    }
    const headCommit = (await commitRes.json()) as GitCommitResponse;

    const { data } = await getSiteData(env);
    data.announcements = Array.isArray(data.announcements) ? data.announcements : [];
    mutator(data);

    data.updatedAt = new Date().toISOString();
    data.notes.sort(compareNotesByDateDesc);
    data.classes.sort(compareWeeklyClasses);
    data.makeups.sort(compareItemsByDateAsc);
    data.announcements.sort(compareAnnouncements);

    const siteDataJson = JSON.stringify(data, null, 2) + "\n";
    const siteDataBlobSha = await createGitBlobFromBase64Chunks(env, [
      Buffer.from(siteDataJson, "utf8").toString("base64")
    ]);

    const treeEntries = [
      ...pendingBlobs.map((b) => ({
        path: b.path,
        mode: "100644" as const,
        type: "blob" as const,
        sha: b.blobSha
      })),
      {
        path: SITE_DATA_PATH,
        mode: "100644" as const,
        type: "blob" as const,
        sha: siteDataBlobSha
      }
    ];

    const treeRes = await fetch(`${repoBase}/git/trees`, {
      method: "POST",
      headers: githubHeaders(env),
      body: JSON.stringify({
        base_tree: headCommit.tree.sha,
        tree: treeEntries
      })
    });
    if (!treeRes.ok) {
      const body = await treeRes.text();
      throw new Error(`GitHub POST git/trees failed (${treeRes.status}): ${body}`);
    }
    const newTree = (await treeRes.json()) as GitTreeResponse;

    const newCommitRes = await fetch(`${repoBase}/git/commits`, {
      method: "POST",
      headers: githubHeaders(env),
      body: JSON.stringify({
        message: commitMessage,
        tree: newTree.sha,
        parents: [headCommitSha]
      })
    });
    if (!newCommitRes.ok) {
      const body = await newCommitRes.text();
      throw new Error(`GitHub POST git/commits failed (${newCommitRes.status}): ${body}`);
    }
    const newCommit = (await newCommitRes.json()) as { sha: string };

    const patchRes = await fetch(`${repoBase}/git/refs/heads/${encodeURIComponent(branch)}`, {
      method: "PATCH",
      headers: githubHeaders(env),
      body: JSON.stringify({ sha: newCommit.sha })
    });

    if ((patchRes.status === 409 || patchRes.status === 422) && attempt < 2) {
      continue;
    }
    if (!patchRes.ok) {
      const body = await patchRes.text();
      throw new Error(`GitHub PATCH ref failed (${patchRes.status}): ${body}`);
    }

    return data;
  }

  throw new Error("GitHub atomic commit conflict after retries");
}

export async function updateSiteData(
  env: Env,
  mutator: (data: SiteData) => void,
  commitMessage: string
): Promise<SiteData> {
  return commitSiteChanges(env, mutator, [], commitMessage);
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
