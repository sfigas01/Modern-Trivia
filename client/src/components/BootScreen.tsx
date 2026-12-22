// The loading screen shown while a page downloads. It repeats the markup inside
// #root in client/index.html, which also holds the styles, so the first paint
// carries on unchanged once React takes over. Keep the two in step.
export function BootScreen() {
  return (
    <div className="boot" data-pixel={import.meta.env.VITE_PIXEL_UI} role="status">
      <div className="boot-title">
        SUPER
        <br />
        QUESTLY
      </div>
      <div className="boot-text">Loading…</div>
    </div>
  );
}
