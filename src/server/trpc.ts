import { initTRPC } from '@trpc/server';
import { transformer } from '../shared/transformer';
import { Context } from './context';
import { context, reddit } from '@devvit/web/server';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  checkMutualRightSwipe,
  findNextSwipeCandidate,
  genderValues,
  getConfig,
  getCurrentUserProfile,
  getSwipes,
  getTopMatchesForUser,
  endSession,
  saveSwipe,
  setConfig,
  startSession,
  summarizeSwipeCounts,
  toPublicSelfProfile,
  uniqueGenders,
  upsertCurrentUserProfile,
} from './core/matchmaking';

/**
 * Initialization of tRPC backend
 * Should be done only once per backend!
 */
const t = initTRPC.context<Context>().create({
  transformer,
});

/**
 * Export reusable router and procedure helpers
 * that can be used throughout the router
 */
export const router = t.router;
export const publicProcedure = t.procedure;

const swipeDirectionValues = ['left', 'right'] as const;

function requirePostId(): string {
  if (!context.postId) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'This interaction must happen in a post context.',
    });
  }

  return context.postId;
}

function requireActiveSession(config: { sessionActive: boolean; sessionEndsAtMs: number | null }) {
  if (!config.sessionActive || !config.sessionEndsAtMs) {
    throw new TRPCError({
      code: 'PRECONDITION_FAILED',
      message: 'A moderator must start a live session before joining.',
    });
  }
}

async function getModerationStatus(): Promise<boolean> {
  try {
    const user = await reddit.getCurrentUser();
    if (!user) {
      return false;
    }

    const perms = await user.getModPermissionsForSubreddit(context.subredditName);
    return perms.length > 0;
  } catch {
    return false;
  }
}

async function buildMatchmakingState() {
  const postId = requirePostId();
  const username = await reddit.getCurrentUsername();
  const config = await getConfig(postId);
  const isModerator = await getModerationStatus();

  if (!username) {
    return {
      username: null,
      postId,
      subredditName: context.subredditName,
      isSignedIn: false,
      isModerator,
      config,
      profile: null,
      topMatches: [],
      swipeCandidate: null,
      swipeStats: { left: 0, right: 0 },
    };
  }

  const currentProfile = await getCurrentUserProfile(postId);
  if (!currentProfile) {
    return {
      username,
      postId,
      subredditName: context.subredditName,
      isSignedIn: true,
      isModerator,
      config,
      profile: null,
      topMatches: [],
      swipeCandidate: null,
      swipeStats: { left: 0, right: 0 },
    };
  }

  const topMatches = await getTopMatchesForUser(
    postId,
    username,
    config.topMatchCount
  );

  const swipes = await getSwipes(postId, username);
  const swipeCandidate = await findNextSwipeCandidate({
    postId,
    username,
    excludedUsernames: topMatches.map((match) => match.username),
  });

  return {
    username,
    postId,
    subredditName: context.subredditName,
    isSignedIn: true,
    isModerator,
    config,
    profile: toPublicSelfProfile(currentProfile),
    topMatches,
    swipeCandidate,
    swipeStats: summarizeSwipeCounts(swipes),
  };
}

export const appRouter = t.router({
  init: t.router({
    get: publicProcedure.query(async () => {
      const username = await reddit.getCurrentUsername();

      return {
        postId: context.postId,
        username,
      };
    }),
  }),
  matchmaking: t.router({
    state: publicProcedure.query(async () => {
      return await buildMatchmakingState();
    }),
    setConfig: publicProcedure
      .input(
        z.object({
          topMatchCount: z.number().int().min(1).max(10),
          sessionDurationMinutes: z.number().int().min(10).max(180),
        })
      )
      .mutation(async ({ input }) => {
        const isModerator = await getModerationStatus();
        const postId = requirePostId();
        if (!isModerator) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Only moderators can configure top match count.',
          });
        }

          await setConfig(postId, {
            topMatchCount: input.topMatchCount,
            sessionDurationMinutes: input.sessionDurationMinutes,
          });
        return await buildMatchmakingState();
      }),
      startSession: publicProcedure
        .input(
          z.object({
            durationMinutes: z.number().int().min(10).max(180),
            topMatchCount: z.number().int().min(1).max(10),
          })
        )
        .mutation(async ({ input }) => {
          const isModerator = await getModerationStatus();
          const postId = requirePostId();
          if (!isModerator) {
            throw new TRPCError({
              code: 'FORBIDDEN',
              message: 'Only moderators can start a live session.',
            });
          }

          await startSession({
            postId,
            durationMinutes: input.durationMinutes,
            topMatchCount: input.topMatchCount,
          });
          return await buildMatchmakingState();
        }),
      endSession: publicProcedure.mutation(async () => {
        const isModerator = await getModerationStatus();
        const postId = requirePostId();
        if (!isModerator) {
          throw new TRPCError({
            code: 'FORBIDDEN',
            message: 'Only moderators can end a live session.',
          });
        }

        await endSession(postId);
        return await buildMatchmakingState();
      }),
    join: publicProcedure
      .input(
        z.object({
          gender: z.enum(genderValues),
          interestedIn: z.array(z.enum(genderValues)).min(1),
        })
      )
      .mutation(async ({ input }) => {
        const postId = requirePostId();
          const config = await getConfig(postId);
          requireActiveSession(config);
        await upsertCurrentUserProfile({
          postId,
          gender: input.gender,
          interestedIn: uniqueGenders(input.interestedIn),
        });

        return await buildMatchmakingState();
      }),
    swipe: publicProcedure
      .input(
        z.object({
          targetUsername: z.string().min(1),
          direction: z.enum(swipeDirectionValues),
        })
      )
      .mutation(async ({ input }) => {
        const postId = requirePostId();
        const config = await getConfig(postId);
        requireActiveSession(config);
        const username = await reddit.getCurrentUsername();
        if (!username) {
          throw new TRPCError({
            code: 'UNAUTHORIZED',
            message: 'You must be logged in to swipe.',
          });
        }

        if (input.targetUsername === username) {
          throw new TRPCError({
            code: 'BAD_REQUEST',
            message: 'You cannot swipe on your own profile.',
          });
        }

        const profile = await getCurrentUserProfile(postId);
        if (!profile) {
          throw new TRPCError({
            code: 'PRECONDITION_FAILED',
            message: 'Join matchmaking first.',
          });
        }

        await saveSwipe({
          postId,
          username,
          targetUsername: input.targetUsername,
          direction: input.direction,
        });

        const matched =
          input.direction === 'right'
            ? await checkMutualRightSwipe({
                postId,
                username,
                targetUsername: input.targetUsername,
              })
            : false;

        return {
          matched,
          state: await buildMatchmakingState(),
        };
      }),
  }),
});

export type AppRouter = typeof appRouter;
