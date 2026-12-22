/** Opens the phone's own camera app or gallery. (A live camera in the page would need https.) */
export function PhotoButton({ label, camera, disabled, className = '', onFiles }: { label: string; camera?: boolean; disabled?: boolean; className?: string; onFiles: (f: File[]) => void }) {
  return (
    <label className={`btn phFile ${className}`} aria-disabled={disabled}>{label}
      <input type="file" accept="image/*" {...(camera ? { capture: 'environment' as const } : { multiple: true })} disabled={disabled}
        onChange={(e) => { const f = Array.from(e.target.files ?? []); e.target.value = ''; if (f.length) onFiles(f); }} />
    </label>
  );
}

/** Both choices, for the office and bench screens. A PC has no camera app, so it only gets "Choose photos". */
export function PhotoButtons({ disabled, onFiles }: { disabled?: boolean; onFiles: (f: File[]) => void }) {
  return (
    <>
      <PhotoButton label="Take photo" camera className="touchOnly" disabled={disabled} onFiles={onFiles} />
      <PhotoButton label="Choose photos" disabled={disabled} onFiles={onFiles} />
    </>
  );
}
