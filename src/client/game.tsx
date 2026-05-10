import './index.css';

import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { trpc } from './trpc';
import type { inferRouterOutputs } from '@trpc/server';
import type { AppRouter } from '../server/trpc';

type RouterOutputs = inferRouterOutputs<AppRouter>;
type MatchmakingState = RouterOutputs['matchmaking']['state'];
type Gender =
  | 'man'
  | 'woman'
  | 'nonbinary'
  | 'other'
  | 'prefer_not_to_say';

const genderOptions: Array<{ value: Gender; label: string }> = [
  { value: 'man', label: 'Man' },
  { value: 'woman', label: 'Woman' },
  { value: 'nonbinary', label: 'Non-binary' },
  { value: 'other', label: 'Other' },
  { value: 'prefer_not_to_say', label: 'Prefer not to say' },
];

function ContributionList({
  contributions,
}: {
  contributions:
    | Array<{
        kind: 'post' | 'comment';
        preview: string;
        subredditName: string;
        score: number;
      }>
    | undefined;
}) {
  if (!contributions || contributions.length === 0) {
    return (
      <p className="mt-2 text-xs muted">
        No accessible SFW contributions found.
      </p>
    );
  }

  return (
    <ul className="mt-2 space-y-2">
      {contributions.map((item, index) => (
        <li
          key={`${item.kind}-${item.subredditName}-${index}`}
          className="rounded-xl border border-[#e4e7eb] bg-[#f8f9fa] p-2.5"
        >
          <p className="text-xs font-semibold uppercase tracking-wide text-[#6a6d73]">
            {item.kind} in r/{item.subredditName}
          </p>
          <p className="mt-1 text-sm text-[#1a1a1b]">{item.preview}</p>
          <p className="mt-1 text-xs text-[#6a6d73]">Score: {item.score}</p>
        </li>
      ))}
    </ul>
  );
}

export const App = () => {
  const [state, setState] = useState<MatchmakingState | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [flashMessage, setFlashMessage] = useState<string | null>(null);

  const [gender, setGender] = useState<Gender>('prefer_not_to_say');
  const [interestedIn, setInterestedIn] = useState<Gender[]>(['prefer_not_to_say']);
  const [topMatchCountInput, setTopMatchCountInput] = useState(3);
  const [durationMinutesInput, setDurationMinutesInput] = useState(45);

  const fetchInit = async () => {
    await trpc.init.get.query();
  };

  const loadState = async () => {
    const data = await trpc.matchmaking.state.query();
    setState(data);
  };

  useEffect(() => {
    void fetchInit();
    void loadState();
  }, []);

  const sessionConfig = state?.config;

  useEffect(() => {
    if (!sessionConfig) {
      return;
    }

    setTopMatchCountInput(sessionConfig.topMatchCount);
    setDurationMinutesInput(sessionConfig.sessionDurationMinutes);
  }, [sessionConfig]);

  const toggleInterestedIn = (value: Gender) => {
    setInterestedIn((prev) => {
      if (prev.includes(value)) {
        if (prev.length === 1) {
          return prev;
        }
        return prev.filter((entry) => entry !== value);
      }

      return [...prev, value];
    });
  };

  const joinMatchmaking = async () => {
    setLoading(true);
    setError(null);
    setFlashMessage(null);

    try {
      const next = await trpc.matchmaking.join.mutate({
        gender,
        interestedIn,
      });
      setState(next);
      setFlashMessage('You joined matchmaking.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to join.');
    } finally {
      setLoading(false);
    }
  };

  const updateConfig = async () => {
    setLoading(true);
    setError(null);
    setFlashMessage(null);

    try {
      const next = await trpc.matchmaking.setConfig.mutate({
        topMatchCount: topMatchCountInput,
        sessionDurationMinutes: durationMinutesInput,
      });
      setState(next);
      setFlashMessage('Session settings updated.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to update settings.');
    } finally {
      setLoading(false);
    }
  };

  const startLiveSession = async () => {
    setLoading(true);
    setError(null);
    setFlashMessage(null);

    try {
      const next = await trpc.matchmaking.startSession.mutate({
        durationMinutes: durationMinutesInput,
        topMatchCount: topMatchCountInput,
      });
      setState(next);
      setFlashMessage('Live session started.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to start session.');
    } finally {
      setLoading(false);
    }
  };

  const endLiveSession = async () => {
    setLoading(true);
    setError(null);
    setFlashMessage(null);

    try {
      const next = await trpc.matchmaking.endSession.mutate();
      setState(next);
      setFlashMessage('Live session ended.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to end session.');
    } finally {
      setLoading(false);
    }
  };

  const swipe = async (direction: 'left' | 'right') => {
    if (!state?.swipeCandidate) {
      return;
    }

    setLoading(true);
    setError(null);
    setFlashMessage(null);

    try {
      const response = await trpc.matchmaking.swipe.mutate({
        targetUsername: state.swipeCandidate.username,
        direction,
      });
      setState(response.state);
      if (response.matched) {
        setFlashMessage(`It's a match with u/${state.swipeCandidate.username}!`);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Failed to record swipe.');
    } finally {
      setLoading(false);
    }
  };

  const isJoined = Boolean(state?.profile);
  const [activeTab, setActiveTab] = useState<'discover' | 'matches' | 'profile'>('discover');
  const sessionEndsAtMs = state?.config?.sessionEndsAtMs ?? null;
  const minutesRemaining = sessionEndsAtMs
    ? Math.max(0, Math.ceil((sessionEndsAtMs - Date.now()) / 60000))
    : null;
  const sessionActive = Boolean(state?.config?.sessionActive);

  return (
    <div className="flex h-screen flex-col overflow-hidden bg-white">
      {/* Header */}
      <div className="border-b border-[#e4e7eb] bg-white px-4 py-3">
        <div className="flex items-center gap-2">
          <img className="w-8 object-contain" src="/snoo.png" alt="Snoo" />
          <div className="flex-1">
            <p className="text-xs font-semibold uppercase tracking-[0.13em] text-[#ff4500]">
              letsmatchit
            </p>
            <p className="text-xs muted">r/{state?.subredditName ?? 'your-subreddit'}</p>
            <p className="text-[11px] text-[#6a6d73]">
              {sessionActive
                ? `Live session · ${minutesRemaining ?? 0} min left`
                : 'Waiting for a moderator to start a live session'}
            </p>
          </div>
          {state?.isModerator && (
            <span className="rounded bg-[#ff4500] px-2 py-1 text-xs font-bold text-white">MOD</span>
          )}
        </div>
      </div>

      {/* Messages */}
      <div className="px-4 pt-2">
        {error ? (
          <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        ) : null}
        {flashMessage ? (
          <p className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-xs text-green-700">
            {flashMessage}
          </p>
        ) : null}
      </div>

      {/* Content Area - No Scroll */}
      <div className="flex-1 overflow-hidden px-4 py-4">
        {!state?.isSignedIn ? (
          <div className="rounded-xl border border-[#e4e7eb] bg-[#f8f9fa] p-4 text-center">
            <p className="text-sm muted">Sign in to Reddit to start matching.</p>
          </div>
        ) : !sessionActive ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-[#e4e7eb] bg-[#f8f9fa] p-4 text-center">
              <p className="text-sm font-semibold text-[#1a1a1b]">Live session not started</p>
              <p className="mt-1 text-xs text-[#6a6d73]">
                A moderator starts the session, then members can join.
              </p>
            </div>

            {state?.isModerator ? (
              <div className="reddit-card space-y-3 p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#6a6d73]">
                  Moderator controls
                </p>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide">
                    Session duration (minutes)
                  </label>
                  <input
                    className="input-reddit mt-1.5 w-full px-3 py-2 text-sm"
                    type="number"
                    min={10}
                    max={180}
                    value={durationMinutesInput}
                    onChange={(event) =>
                      setDurationMinutesInput(Number(event.target.value))
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide">
                    Top matches per user
                  </label>
                  <input
                    className="input-reddit mt-1.5 w-full px-3 py-2 text-sm"
                    type="number"
                    min={1}
                    max={10}
                    value={topMatchCountInput}
                    onChange={(event) =>
                      setTopMatchCountInput(Number(event.target.value))
                    }
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    className="btn-secondary flex-1 py-2 text-xs font-bold disabled:opacity-50"
                    onClick={updateConfig}
                    disabled={loading}
                  >
                    Save settings
                  </button>
                  <button
                    className="btn-primary flex-1 py-2 text-xs font-bold disabled:opacity-50"
                    onClick={startLiveSession}
                    disabled={loading}
                  >
                    Start live session
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        ) : !isJoined ? (
          // Setup / Join Form
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide">Your gender</label>
              <select
                className="input-reddit mt-1.5 w-full px-3 py-2 text-sm"
                value={gender}
                onChange={(event) => setGender(event.target.value as Gender)}
              >
                {genderOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block text-xs font-semibold uppercase tracking-wide">Interested in</label>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                {genderOptions.map((option) => (
                  <label
                    key={option.value}
                    className="flex items-center gap-2 rounded border border-[#e4e7eb] bg-[#f8f9fa] px-2 py-1.5 text-xs"
                  >
                    <input
                      type="checkbox"
                      checked={interestedIn.includes(option.value)}
                      onChange={() => toggleInterestedIn(option.value)}
                    />
                    <span>{option.label}</span>
                  </label>
                ))}
              </div>
            </div>

            <button
              className="btn-primary w-full py-2.5 text-sm font-bold disabled:opacity-50"
              onClick={joinMatchmaking}
              disabled={loading}
            >
              Start Matching
            </button>
          </div>
        ) : activeTab === 'discover' ? (
          // Swipe / Discover Tab
          state.swipeCandidate ? (
            <div className="flex flex-col">
              <div className="reddit-card flex-1 p-4">
                <p className="font-bold text-[#1a1a1b]">u/{state.swipeCandidate.username}</p>
                <p className="mt-2 text-xs text-[#6a6d73]">{state.swipeCandidate.summary}</p>
                <div className="mt-3">
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#6a6d73]">Top posts & comments</p>
                  <ContributionList contributions={state.swipeCandidate.contributions} />
                </div>
              </div>
              <div className="mt-4 flex gap-3">
                <button
                  className="btn-secondary flex-1 py-2.5 font-bold disabled:opacity-50"
                  onClick={() => swipe('left')}
                  disabled={loading}
                >
                  👎 Pass
                </button>
                <button
                  className="btn-primary flex-1 py-2.5 font-bold disabled:opacity-50"
                  onClick={() => swipe('right')}
                  disabled={loading}
                >
                  ❤️ Like
                </button>
              </div>
            </div>
          ) : (
            <div className="rounded-xl border border-[#e4e7eb] bg-[#f8f9fa] p-4 text-center">
              <p className="text-sm muted">No more profiles right now. Check back later!</p>
            </div>
          )
        ) : activeTab === 'matches' ? (
          // Matches Tab
          state.topMatches.length > 0 ? (
            <div className="space-y-2 overflow-y-auto" style={{ maxHeight: 'calc(100vh - 280px)' }}>
              {state.topMatches.map((match) => (
                <div
                  key={match.username}
                  className="rounded-xl border border-[#d9dbe0] bg-white p-3"
                >
                  <p className="font-bold text-[#1a1a1b]">u/{match.username}</p>
                  <p className="mt-1 text-xs text-[#6a6d73]">{match.summary}</p>
                  <p className="mt-1 text-xs font-semibold text-[#ff4500]">Match: {match.score}%</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-xl border border-[#e4e7eb] bg-[#f8f9fa] p-4 text-center">
              <p className="text-sm muted">Not enough compatible users yet.</p>
            </div>
          )
        ) : (
          // Profile Tab
          <div className="space-y-3 overflow-y-auto" style={{ maxHeight: 'calc(100vh - 280px)' }}>
            <div className="reddit-card p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#6a6d73]">Your profile</p>
              <p className="mt-2 text-xs text-[#2c2f35]">{state.profile?.summary}</p>
            </div>
            <div className="reddit-card p-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#6a6d73]">Swipe stats</p>
              <p className="mt-2 text-sm text-[#1a1a1b]">
                ❤️ {state.swipeStats.right} · 👎 {state.swipeStats.left}
              </p>
            </div>
            {state.isModerator ? (
              <div className="reddit-card space-y-3 p-3">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#6a6d73]">
                  Moderator session controls
                </p>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide">
                    Session duration (minutes)
                  </label>
                  <input
                    className="input-reddit mt-1.5 w-full px-3 py-2 text-sm"
                    type="number"
                    min={10}
                    max={180}
                    value={durationMinutesInput}
                    onChange={(event) =>
                      setDurationMinutesInput(Number(event.target.value))
                    }
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold uppercase tracking-wide">
                    Top matches per user
                  </label>
                  <input
                    className="input-reddit mt-1.5 w-full px-3 py-2 text-sm"
                    type="number"
                    min={1}
                    max={10}
                    value={topMatchCountInput}
                    onChange={(event) =>
                      setTopMatchCountInput(Number(event.target.value))
                    }
                  />
                </div>
                <div className="flex gap-2">
                  <button
                    className="btn-secondary flex-1 py-2 text-xs font-bold disabled:opacity-50"
                    onClick={updateConfig}
                    disabled={loading}
                  >
                    Save settings
                  </button>
                  <button
                    className="btn-secondary flex-1 py-2 text-xs font-bold disabled:opacity-50"
                    onClick={endLiveSession}
                    disabled={loading}
                  >
                    End session
                  </button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </div>

      {/* Bottom Navigation - Fixed */}
      {isJoined && (
        <div className="border-t border-[#e4e7eb] bg-white px-4 py-2">
          <div className="flex gap-2">
            <button
              onClick={() => setActiveTab('discover')}
              className={`flex-1 rounded py-2 text-xs font-bold transition ${
                activeTab === 'discover'
                  ? 'bg-[#ff4500] text-white'
                  : 'border border-[#e4e7eb] text-[#1a1a1b] hover:bg-[#f8f9fa]'
              }`}
            >
              🔥 Discover
            </button>
            <button
              onClick={() => setActiveTab('matches')}
              className={`flex-1 rounded py-2 text-xs font-bold transition ${
                activeTab === 'matches'
                  ? 'bg-[#ff4500] text-white'
                  : 'border border-[#e4e7eb] text-[#1a1a1b] hover:bg-[#f8f9fa]'
              }`}
            >
              ⭐ Matches
            </button>
            <button
              onClick={() => setActiveTab('profile')}
              className={`flex-1 rounded py-2 text-xs font-bold transition ${
                activeTab === 'profile'
                  ? 'bg-[#ff4500] text-white'
                  : 'border border-[#e4e7eb] text-[#1a1a1b] hover:bg-[#f8f9fa]'
              }`}
            >
              👤 You
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
