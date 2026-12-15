export const titles = [
  'Unit circle',
  'Wave motion',
  'Perspective',
  'Quadratic roots',
  'Vectors',
  'Conic sections',
];
const blue = '#2454bc';
const red = '#bf4224';

export function Drawing({ index }: { index: number }) {
  return (
    <svg width="360" height="214" viewBox="0 0 360 214" aria-hidden="true">
      <g fill="none" stroke="#262f39" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
        {index !== 2 && <path d="M25 121H338l-6 -4m6 4 -6 4M164 194V22l-4 6m4 -6 4 6" />}
        {index === 0 && (
          <>
            <circle cx="164" cy="121" r="80" stroke={blue} strokeWidth="2.6" />
            <path stroke={red} strokeWidth="2.6" d="M164 121l56 -57v57zM188 121Q188 110 181 104" />
            <circle cx="220" cy="64" r="4" fill={red} stroke="none" />
          </>
        )}
        {index === 1 && (
          <>
            <path d="M26 121q35 -116 70 0t70 0t70 0t70 0" stroke={blue} strokeWidth="3" />
            <path d="M26 68q35 0 70 53t70 0t70 0t70 0" stroke={red} strokeDasharray="5 6" />
          </>
        )}
        {index === 2 && (
          <>
            <path
              d="M16 66H344M16 66L196 181 344 66 196 98Z M16 66L196 20 344 66"
              stroke="#95846b"
              strokeDasharray="5 4"
            />
            <path
              d="M196 181V98L99 80v39zM196 98l67 -14v45l-67 52M99 80l67 -14 97 18"
              stroke={blue}
              strokeWidth="2.6"
            />
          </>
        )}
        {index === 3 && <path d="M65 24Q170 331 275 24" stroke={red} strokeWidth="3" />}
        {index === 4 && (
          <>
            <path d="M164 121L104 55 215 27 275 93Z" strokeDasharray="5 5" />
            <path d="M164 121L215 27l-10 5m10 -5 2 12" stroke={red} strokeWidth="3" />
            <path
              d="M164 121L275 93l-11 -3m11 3 -8 8M164 121L104 55l12 3m-12 -3 2 12"
              stroke={blue}
              strokeWidth="3"
            />
          </>
        )}
        {index === 5 && (
          <g transform="rotate(-20 164 121)" stroke={blue} strokeWidth="2.5">
            <ellipse cx="164" cy="121" rx="122" ry="50" />
            <ellipse cx="164" cy="121" rx="86" ry="35" strokeDasharray="4 5" />
          </g>
        )}
      </g>
      <text
        x="24"
        y="39"
        fill={index === 2 ? red : blue}
        fontSize="18"
        fontFamily="Georgia, serif"
        fontStyle="italic"
      >
        {['r = 1', 'sin ωt', '01', 'y = ax² + c', 'a + b', 'e < 1'][index]}
      </text>
      {index === 0 && (
        <text x="230" y="58" fontSize="15" fontStyle="italic" fill={red}>
          (cos θ, sin θ)
        </text>
      )}
    </svg>
  );
}
