// The three contours of the supplied favicon, without its plate. Each can move independently.
export function StackMark({ size }: { readonly size: number }) {
  return (
    <svg role="img" aria-label="Icon Studio" style={{ width: size, height: size }} viewBox="0 0 24 24" fill="#f6821f">
      <path d="M7.62 4.45C9.5 3.7 10.62 3.25 12 3.25s2.5.45 4.38 1.2l2.97 1.19C21.25 6.4 22.75 6.99 22.75 8s-1.5 1.6-3.4 2.36l-2.97 1.19c-1.88.75-3 1.2-4.38 1.2s-2.5-.45-4.38-1.2l-2.97-1.19C2.75 9.6 1.25 9.01 1.25 8s1.5-1.6 3.4-2.36Z" />
      {[12, 16].map((y) => (
        <path
          key={y}
          d={`M2 ${y}q1 0.9 3 1.69l2.9 1.16C9.6 ${y + 3.53} 10.7 ${y + 4} 12 ${y + 4}s2.4-.47 4.1-1.15L19 ${y + 1.69}q2-.79 3-1.69`}
          fill="none"
          stroke="#f6821f"
          strokeWidth="1.5"
          strokeLinecap="round"
        />
      ))}
    </svg>
  );
}
