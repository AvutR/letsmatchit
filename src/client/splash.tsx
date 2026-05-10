import './index.css';

import { navigateTo } from '@devvit/web/client';
import { context, requestExpandedMode } from '@devvit/web/client';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

export const Splash = () => {
  return (
    <div className="relative flex min-h-screen items-center justify-center px-4 py-10">
      <main className="reddit-shell">
        <section className="reddit-card mx-auto max-w-xl px-6 py-8 text-center sm:px-8">
          <img
            className="mx-auto w-28 object-contain sm:w-32"
            src="/snoo.png"
            alt="Snoo"
          />
          <p className="mt-4 text-xs font-semibold uppercase tracking-[0.14em] text-[#ff4500]">
            Reddit Matchmaking
          </p>
          <h1 className="reddit-title mt-2 text-3xl font-extrabold sm:text-4xl">
            Hey {context.username ?? 'user'}
          </h1>
          <p className="muted mx-auto mt-3 max-w-md text-base">
            Discover people in your community with profile-based matching and swipe to connect.
          </p>

          <div className="mt-7 flex items-center justify-center">
            <button
              className="btn-primary h-11 cursor-pointer px-6 text-sm"
              onClick={(e) => requestExpandedMode(e.nativeEvent, 'game')}
            >
              Start Matching
            </button>
          </div>

          <div className="mt-6 border-t border-[#eceff1] pt-4 text-sm">
            <button className="link-reddit cursor-pointer" onClick={() => navigateTo('https://developers.reddit.com/docs')}>
              Docs
            </button>
            <span className="mx-2 text-[#c8cdd2]">|</span>
            <button className="link-reddit cursor-pointer" onClick={() => navigateTo('https://www.reddit.com/r/Devvit')}>
              r/Devvit
            </button>
            <span className="mx-2 text-[#c8cdd2]">|</span>
            <button className="link-reddit cursor-pointer" onClick={() => navigateTo('https://discord.com/invite/R7yu2wh9Qz')}>
              Discord
            </button>
          </div>
        </section>
      </main>

      <footer className="absolute bottom-4 text-xs muted">
        Built for communities on Reddit
      </footer>
    </div>
  );
};

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Splash />
  </StrictMode>
);
