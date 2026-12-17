import { useLayoutEffect, useState } from 'react';
import { StackMark } from '#components/stack-mark';

// Inline in the prerendered shell. No icon, font, bundle or stylesheet request gates first paint.
export const SplashStyles = `
  #studio-splash {
    position: fixed; inset: 0; z-index: 1000; display: grid; place-items: center;
    background: #fff; --out: cubic-bezier(.23,1,.32,1);
  }
  .dark #studio-splash { background: #101010 }
  #studio-splash svg { overflow: visible }
  #studio-root:has(> :not(script,style,link)) + #studio-splash[data-settled] {
    pointer-events: none;
    animation: reveal-studio var(--reveal,200ms) var(--out) both;
  }
  @keyframes reveal-studio { to { opacity: 0; visibility: hidden } }
  @media (prefers-reduced-motion: no-preference) {
    #studio-splash path { animation: stack-drop 1400ms var(--out) infinite both }
    #studio-splash path:nth-child(2) { animation-delay: -90ms }
    #studio-splash path:nth-child(3) { animation-delay: -180ms }
    @keyframes stack-drop {
      0% { opacity: 0; transform: translateY(-9px) }
      12% { opacity: 1; transform: translateY(.45px) }
      16%, 60% { opacity: 1; transform: translateY(0); animation-timing-function: cubic-bezier(.77,0,.175,1) }
      88%, 100% { opacity: 0; transform: translateY(10px) }
    }
  }
  @media (prefers-reduced-motion: reduce) {
    #studio-splash { --reveal: 0s }
  }`;

export function Splash() {
  const [settled, setSettled] = useState(false);
  const [finished, setFinished] = useState(false);

  useLayoutEffect(() => {
    // Count time already spent painting the shell. Never wait for another loop on a slow connection.
    const drop = document.querySelector('#studio-splash path')?.getAnimations()[0];
    const remaining = drop ? 250 - Number(drop.currentTime) : 0;
    const timer = window.setTimeout(() => setSettled(true), Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, []);

  if (finished) {
    return null;
  }
  return (
    <div
      id="studio-splash"
      role="status"
      aria-label="Loading Icon Studio"
      data-settled={settled || undefined}
      onAnimationEnd={(event) => {
        if (event.animationName === 'reveal-studio') {
          setFinished(true);
        }
      }}
    >
      <StackMark size={64} />
    </div>
  );
}
