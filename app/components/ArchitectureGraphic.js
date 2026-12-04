export default function ArchitectureGraphic() {
  return (
    <div className="architecture-graphic" aria-hidden="true">
      <div className="architecture-grid" />
      <div className="architecture-label architecture-label-top">SYSTEM ARCHITECTURE / 01</div>
      <svg viewBox="0 0 520 400" role="presentation" focusable="false">
        <defs><linearGradient id="architecture-line" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#6689c9" /><stop offset="1" stopColor="#d1ddf7" /></linearGradient></defs>
        <g fill="none" stroke="url(#architecture-line)" strokeWidth="1.5" opacity=".8">
          <path d="M92 198h70M258 198h75M401 198h35M207 156v-48h96v90M207 240v48h96v-90M367 156V97h69M367 240v59h69" />
          <path d="M92 198v-93h69M92 198v94h69" strokeDasharray="5 7" opacity=".55" />
        </g>
        <g fill="#12233d" stroke="#88a7df" strokeWidth="1.4">
          <rect x="24" y="165" width="68" height="66" rx="9" /><rect x="162" y="156" width="96" height="84" rx="10" /><rect x="333" y="156" width="68" height="84" rx="10" /><rect x="436" y="168" width="62" height="60" rx="9" /><rect x="161" y="77" width="92" height="62" rx="9" /><rect x="161" y="261" width="92" height="62" rx="9" /><rect x="436" y="67" width="62" height="60" rx="9" /><rect x="436" y="269" width="62" height="60" rx="9" />
        </g>
        <g fill="#dce8ff" fontFamily="ui-monospace, SFMono-Regular, Consolas, monospace" textAnchor="middle" fontSize="11" letterSpacing="1">
          <text x="58" y="203">CLIENT</text><text x="210" y="194">API</text><text x="210" y="211">LAYER</text><text x="367" y="194">CORE</text><text x="367" y="211">LOGIC</text><text x="467" y="202">DATA</text><text x="207" y="113">SERVICE A</text><text x="207" y="297">SERVICE B</text><text x="467" y="102">EVENTS</text><text x="467" y="304">SYSTEMS</text>
        </g>
        <g fill="#83aaff"><circle cx="92" cy="198" r="4" /><circle cx="303" cy="198" r="4" /><circle cx="436" cy="97" r="4" /><circle cx="436" cy="299" r="4" /></g>
      </svg>
      <div className="architecture-label architecture-label-bottom">DESIGNED FOR CLARITY · BUILT FOR CHANGE</div>
    </div>
  );
}
