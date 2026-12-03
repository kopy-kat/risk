const KEYS: [string, string][] = [
  ['Space', 'Main action'],
  ['← →', 'Fewer or more, ⇧ for min or max'],
  ['⇧click', 'Deploy all'],
  ['Esc', 'Deselect'],
  ['⌘Z', 'Undo before rolling'],
]

interface Props {
  seed: number
  onClose(): void
}

export function Settings({ seed, onClose }: Props) {
  return (
    <>
      <div className="popover-scrim" onClick={onClose} />
      <div className="popover" role="dialog" aria-label="Settings">
        <p className="note">Attacks repeat until the territory falls or one army is left.</p>
        <div className="row seedrow">
          <span className="mono-label">Seed</span>
          <button
            className="seedval"
            title="Copy"
            onClick={() => navigator.clipboard?.writeText(String(seed))}
          >{seed}</button>
        </div>

        <div className="keys">
          <span className="mono-label">Keys</span>
          {KEYS.map(([k, what]) => (
            <div className="keyrow" key={k}>
              <dt><kbd>{k}</kbd></dt>
              <dd>{what}</dd>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}
