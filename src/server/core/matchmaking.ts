import { reddit, redis } from '@devvit/web/server';

export const genderValues = [
  'man',
  'woman',
  'nonbinary',
  'other',
  'prefer_not_to_say',
] as const;

export type Gender = (typeof genderValues)[number];
export type SwipeDirection = 'left' | 'right';

export type PublicContribution = {
  kind: 'post' | 'comment';
  preview: string;
  permalink: string;
  subredditName: string;
  score: number;
  createdAtMs: number;
};

type MatchmakingConfig = {
  topMatchCount: number;
  sessionDurationMinutes: number;
  sessionEndsAtMs: number | null;
  sessionActive: boolean;
};

type StoredProfile = {
  username: string;
  userId?: string;
  gender: Gender;
  interestedIn: Gender[];
  summary: string;
  contributions: PublicContribution[];
  createdAtMs: number;
  commentKarma: number;
  linkKarma: number;
  joinedAtMs: number;
};

export type PublicProfile = {
  username: string;
  gender: Gender;
  summary: string;
  contributions: PublicContribution[];
  accountAgeYears: number;
  combinedKarma: number;
};

type ScoredProfile = {
  profile: StoredProfile;
  score: number;
};

const DEFAULT_TOP_MATCH_COUNT = 3;
const DEFAULT_SESSION_DURATION_MINUTES = 45;
const CONTRIBUTION_SCAN_LIMIT = 15;
const CONTRIBUTION_RESULT_LIMIT = 3;
const PREVIEW_MAX_LEN = 180;

const key = {
  config: (postId: string) => `mm:${postId}:config`,
  participants: (postId: string) => `mm:${postId}:participants`,
  profile: (postId: string, username: string) => `mm:${postId}:profile:${username}`,
  swipes: (postId: string, username: string) => `mm:${postId}:swipes:${username}`,
};

async function readJson<T>(redisKey: string, fallback: T): Promise<T> {
  const raw = await redis.get(redisKey);
  if (!raw) {
    return fallback;
  }

  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

async function writeJson<T>(redisKey: string, value: T): Promise<void> {
  await redis.set(redisKey, JSON.stringify(value));
}

function toPublicProfile(profile: StoredProfile): PublicProfile {
  const accountAgeYears = Math.max(
    0,
    Math.floor((Date.now() - profile.createdAtMs) / (365 * 24 * 60 * 60 * 1000))
  );

  return {
    username: profile.username,
    gender: profile.gender,
    summary: profile.summary,
    contributions: profile.contributions,
    accountAgeYears,
    combinedKarma: Math.max(0, profile.commentKarma + profile.linkKarma),
  };
}

function toPreview(value: string): string {
  const normalized = value.replace(/\s+/g, ' ').trim();
  if (!normalized) {
    return 'No text preview available.';
  }

  return normalized.length > PREVIEW_MAX_LEN
    ? `${normalized.slice(0, PREVIEW_MAX_LEN)}...`
    : normalized;
}

async function collectSafePosts(user: NonNullable<Awaited<ReturnType<typeof reddit.getUserByUsername>>>): Promise<PublicContribution[]> {
  const listing = user.getPosts({});
  const posts = await listing.get(CONTRIBUTION_SCAN_LIMIT);
  const contributions: PublicContribution[] = [];

  for (const post of posts) {
    if (post.nsfw || post.quarantined || post.removed || post.spam) {
      continue;
    }

    contributions.push({
      kind: 'post',
      preview: toPreview(post.title || post.body || ''),
      permalink: post.permalink,
      subredditName: post.subredditName,
      score: post.score,
      createdAtMs: post.createdAt.getTime(),
    });
  }

  return contributions;
}

async function collectSafeComments(user: NonNullable<Awaited<ReturnType<typeof reddit.getUserByUsername>>>): Promise<PublicContribution[]> {
  const listing = user.getComments({});
  const comments = await listing.get(CONTRIBUTION_SCAN_LIMIT);
  const contributions: PublicContribution[] = [];

  for (const comment of comments) {
    if (comment.removed || comment.spam) {
      continue;
    }

    let parentPost;
    try {
      parentPost = await reddit.getPostById(comment.postId);
    } catch {
      continue;
    }

    if (
      !parentPost ||
      parentPost.nsfw ||
      parentPost.quarantined ||
      parentPost.removed ||
      parentPost.spam
    ) {
      continue;
    }

    contributions.push({
      kind: 'comment',
      preview: toPreview(comment.body),
      permalink: comment.permalink,
      subredditName: comment.subredditName,
      score: comment.score,
      createdAtMs: comment.createdAt.getTime(),
    });
  }

  return contributions;
}

async function getTopAccessibleContributions(username: string): Promise<PublicContribution[]> {
  const user = await reddit.getUserByUsername(username);
  if (!user || user.nsfw) {
    return [];
  }

  const [posts, comments] = await Promise.all([
    collectSafePosts(user),
    collectSafeComments(user),
  ]);

  const combined = [...posts, ...comments];
  combined.sort((a, b) => b.score - a.score || b.createdAtMs - a.createdAtMs);
  return combined.slice(0, CONTRIBUTION_RESULT_LIMIT);
}

async function ensureProfileHasContributions(
  postId: string,
  profile: StoredProfile
): Promise<StoredProfile> {
  if (Array.isArray(profile.contributions)) {
    return profile;
  }

  const hydrated: StoredProfile = {
    ...profile,
    contributions: await getTopAccessibleContributions(profile.username),
  };
  await setProfile(postId, hydrated);
  return hydrated;
}

function tokenize(value: string): Set<string> {
  return new Set(
    value
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((token) => token.length > 3)
      .slice(0, 60)
  );
}

function isCompatible(a: StoredProfile, b: StoredProfile): boolean {
  return (
    a.interestedIn.includes(b.gender) && b.interestedIn.includes(a.gender)
  );
}

function scoreProfile(viewer: StoredProfile, candidate: StoredProfile): number {
  if (!isCompatible(viewer, candidate)) {
    return -1;
  }

  let score = 100;

  const ageGapYears =
    Math.abs(viewer.createdAtMs - candidate.createdAtMs) /
    (365 * 24 * 60 * 60 * 1000);
  score -= Math.min(30, ageGapYears * 3);

  const viewerKarma = Math.max(1, viewer.commentKarma + viewer.linkKarma);
  const candidateKarma = Math.max(
    1,
    candidate.commentKarma + candidate.linkKarma
  );
  const karmaGap = Math.abs(Math.log10(viewerKarma) - Math.log10(candidateKarma));
  score -= Math.min(20, karmaGap * 10);

  const aTokens = tokenize(viewer.summary);
  const bTokens = tokenize(candidate.summary);
  let overlap = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) {
      overlap += 1;
    }
  }
  score += Math.min(12, overlap * 2);

  return score;
}

function buildSummary(input: {
  username: string;
  displayName: string;
  createdAtMs: number;
  combinedKarma: number;
  about: string;
  nsfw: boolean;
}): string {
  const accountAgeYears = Math.max(
    0,
    Math.floor((Date.now() - input.createdAtMs) / (365 * 24 * 60 * 60 * 1000))
  );

  const aboutText = input.about.trim();
  const shortAbout =
    aboutText.length > 180 ? `${aboutText.slice(0, 180)}...` : aboutText;

  const safeForWork = input.nsfw ? 'profile marked mature' : 'profile marked SFW';

  const identityPart =
    input.displayName && input.displayName !== input.username
      ? `${input.displayName} (u/${input.username})`
      : `u/${input.username}`;

  const bioPart = shortAbout ? `Bio: ${shortAbout}.` : 'Bio: not provided.';

  return `${identityPart}. Account age: ${accountAgeYears} years. Total karma: ${Math.max(
    0,
    input.combinedKarma
  )}. ${safeForWork}. ${bioPart}`;
}

export async function getConfig(postId: string): Promise<MatchmakingConfig> {
  const config = await readJson<Partial<MatchmakingConfig>>(key.config(postId), {
    topMatchCount: DEFAULT_TOP_MATCH_COUNT,
    sessionDurationMinutes: DEFAULT_SESSION_DURATION_MINUTES,
    sessionEndsAtMs: null,
    sessionActive: false,
  });

  const normalized = normalizeConfig(config);
  if (normalized.sessionActive && normalized.sessionEndsAtMs) {
    if (normalized.sessionEndsAtMs <= Date.now()) {
      const expired = {
        ...normalized,
        sessionActive: false,
        sessionEndsAtMs: null,
      };
      await writeJson(key.config(postId), expired);
      return expired;
    }
  }

  return normalized;
}

export async function setConfig(
  postId: string,
  updates: Partial<MatchmakingConfig>
): Promise<MatchmakingConfig> {
  const current = await getConfig(postId);
  const next = normalizeConfig({ ...current, ...updates });
  await writeJson(key.config(postId), next);
  return next;
}

export async function startSession(input: {
  postId: string;
  durationMinutes: number;
  topMatchCount: number;
}): Promise<MatchmakingConfig> {
  const durationMinutes = Math.max(10, Math.min(180, Math.floor(input.durationMinutes)));
  const endsAtMs = Date.now() + durationMinutes * 60 * 1000;
  return await setConfig(input.postId, {
    topMatchCount: input.topMatchCount,
    sessionDurationMinutes: durationMinutes,
    sessionEndsAtMs: endsAtMs,
    sessionActive: true,
  });
}

export async function endSession(postId: string): Promise<MatchmakingConfig> {
  return await setConfig(postId, {
    sessionActive: false,
    sessionEndsAtMs: null,
  });
}

function normalizeConfig(input: Partial<MatchmakingConfig>): MatchmakingConfig {
  const count = Number(input.topMatchCount ?? DEFAULT_TOP_MATCH_COUNT);
  const duration = Number(
    input.sessionDurationMinutes ?? DEFAULT_SESSION_DURATION_MINUTES
  );
  const endsAtMs =
    typeof input.sessionEndsAtMs === 'number' && Number.isFinite(input.sessionEndsAtMs)
      ? input.sessionEndsAtMs
      : null;

  return {
    topMatchCount: Number.isFinite(count)
      ? Math.max(1, Math.min(10, Math.floor(count)))
      : DEFAULT_TOP_MATCH_COUNT,
    sessionDurationMinutes: Number.isFinite(duration)
      ? Math.max(10, Math.min(180, Math.floor(duration)))
      : DEFAULT_SESSION_DURATION_MINUTES,
    sessionEndsAtMs: endsAtMs,
    sessionActive: Boolean(input.sessionActive) && Boolean(endsAtMs),
  };
}

export async function listParticipants(postId: string): Promise<string[]> {
  const participants = await readJson<string[]>(key.participants(postId), []);
  return [...new Set(participants)].filter(Boolean);
}

async function addParticipant(postId: string, username: string): Promise<void> {
  const participants = await listParticipants(postId);
  if (participants.includes(username)) {
    return;
  }
  participants.push(username);
  await writeJson(key.participants(postId), participants);
}

export async function getProfile(
  postId: string,
  username: string
): Promise<StoredProfile | null> {
  const profile = await readJson<StoredProfile | null>(key.profile(postId, username), null);
  return profile;
}

async function setProfile(postId: string, profile: StoredProfile): Promise<void> {
  await writeJson(key.profile(postId, profile.username), profile);
}

async function getCurrentUsernameOrThrow(): Promise<string> {
  const username = await reddit.getCurrentUsername();
  if (!username) {
    throw new Error('You must be logged in to join matchmaking.');
  }
  return username;
}

export async function upsertCurrentUserProfile(input: {
  postId: string;
  gender: Gender;
  interestedIn: Gender[];
}): Promise<StoredProfile> {
  const username = await getCurrentUsernameOrThrow();
  const user = await reddit.getUserByUsername(username);

  const createdAtMs = user?.createdAt?.getTime?.() ?? Date.now();
  const commentKarma = user?.commentKarma ?? 0;
  const linkKarma = user?.linkKarma ?? 0;

  const summary = buildSummary({
    username,
    displayName: user?.displayName ?? username,
    createdAtMs,
    combinedKarma: commentKarma + linkKarma,
    about: user?.about ?? '',
    nsfw: user?.nsfw ?? false,
  });

  const profile: StoredProfile = {
    username,
    userId: user?.id,
    gender: input.gender,
    interestedIn: [...new Set(input.interestedIn)],
    summary,
    contributions: await getTopAccessibleContributions(username),
    createdAtMs,
    commentKarma,
    linkKarma,
    joinedAtMs: Date.now(),
  };

  await setProfile(input.postId, profile);
  await addParticipant(input.postId, username);

  return profile;
}

export async function getCurrentUserProfile(postId: string): Promise<StoredProfile | null> {
  const username = await reddit.getCurrentUsername();
  if (!username) {
    return null;
  }

  const profile = await getProfile(postId, username);
  if (!profile) {
    return null;
  }

  return await ensureProfileHasContributions(postId, profile);
}

export async function getTopMatchesForUser(
  postId: string,
  username: string,
  topMatchCount: number
): Promise<Array<PublicProfile & { score: number }>> {
  const self = await getProfile(postId, username);
  if (!self) {
    return [];
  }

  const hydratedSelf = await ensureProfileHasContributions(postId, self);

  const participants = await listParticipants(postId);
  const scored: ScoredProfile[] = [];

  for (const otherUsername of participants) {
    if (otherUsername === username) {
      continue;
    }

    const candidate = await getProfile(postId, otherUsername);
    if (!candidate) {
      continue;
    }

    const hydratedCandidate = await ensureProfileHasContributions(postId, candidate);

    const score = scoreProfile(hydratedSelf, hydratedCandidate);
    if (score <= 0) {
      continue;
    }

    scored.push({ profile: hydratedCandidate, score });
  }

  scored.sort((a, b) => b.score - a.score || a.profile.username.localeCompare(b.profile.username));

  return scored.slice(0, topMatchCount).map((value) => ({
    ...toPublicProfile(value.profile),
    score: Math.round(value.score),
  }));
}

export async function getSwipes(
  postId: string,
  username: string
): Promise<Record<string, SwipeDirection>> {
  return await readJson<Record<string, SwipeDirection>>(key.swipes(postId, username), {});
}

export async function saveSwipe(input: {
  postId: string;
  username: string;
  targetUsername: string;
  direction: SwipeDirection;
}): Promise<void> {
  const swipes = await getSwipes(input.postId, input.username);
  swipes[input.targetUsername] = input.direction;
  await writeJson(key.swipes(input.postId, input.username), swipes);
}

export async function findNextSwipeCandidate(input: {
  postId: string;
  username: string;
  excludedUsernames: string[];
}): Promise<PublicProfile | null> {
  const self = await getProfile(input.postId, input.username);
  if (!self) {
    return null;
  }
  const hydratedSelf = await ensureProfileHasContributions(input.postId, self);

  const participants = await listParticipants(input.postId);
  const swipes = await getSwipes(input.postId, input.username);

  const blocked = new Set([
    input.username,
    ...input.excludedUsernames,
    ...Object.keys(swipes),
  ]);

  const scored: ScoredProfile[] = [];

  for (const otherUsername of participants) {
    if (blocked.has(otherUsername)) {
      continue;
    }

    const candidate = await getProfile(input.postId, otherUsername);
    if (!candidate) {
      continue;
    }

    const hydratedCandidate = await ensureProfileHasContributions(input.postId, candidate);

    const score = scoreProfile(hydratedSelf, hydratedCandidate);
    if (score <= 0) {
      continue;
    }

    scored.push({ profile: hydratedCandidate, score });
  }

  scored.sort((a, b) => b.score - a.score || a.profile.username.localeCompare(b.profile.username));

  const best = scored[0];
  if (!best) {
    return null;
  }

  return toPublicProfile(best.profile);
}

export async function checkMutualRightSwipe(input: {
  postId: string;
  username: string;
  targetUsername: string;
}): Promise<boolean> {
  const targetSwipes = await getSwipes(input.postId, input.targetUsername);
  return targetSwipes[input.username] === 'right';
}

export function summarizeSwipeCounts(
  swipes: Record<string, SwipeDirection>
): { left: number; right: number } {
  let left = 0;
  let right = 0;

  for (const direction of Object.values(swipes)) {
    if (direction === 'left') {
      left += 1;
    }
    if (direction === 'right') {
      right += 1;
    }
  }

  return { left, right };
}

export function uniqueGenders(genders: Gender[]): Gender[] {
  return [...new Set(genders)];
}

export function toPublicSelfProfile(profile: StoredProfile | null):
  | {
      username: string;
      gender: Gender;
      interestedIn: Gender[];
      summary: string;
      contributions: PublicContribution[];
    }
  | null {
  if (!profile) {
    return null;
  }

  return {
    username: profile.username,
    gender: profile.gender,
    interestedIn: profile.interestedIn,
    summary: profile.summary,
    contributions: profile.contributions,
  };
}
