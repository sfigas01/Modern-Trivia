import { useEffect, useState } from 'react';

interface VisibleArea {
  top: number;
  height: number;
}

// Phone keyboards cover the page without resizing it. The visual viewport is the
// part that is still visible, so a screen laid out inside it stays above the
// keyboard.
function measure(): VisibleArea {
  const viewport = window.visualViewport;
  if (!viewport) return { top: 0, height: window.innerHeight };
  return { top: viewport.offsetTop, height: viewport.height };
}

export function useVisibleArea(): VisibleArea {
  const [area, setArea] = useState(measure);

  useEffect(() => {
    const target = window.visualViewport ?? window;
    const update = () => {
      // Pinch-zooming also shrinks the visual viewport, but isn't a keyboard.
      if ((window.visualViewport?.scale ?? 1) > 1.01) return;
      setArea(measure());
    };
    update();
    target.addEventListener('resize', update);
    target.addEventListener('scroll', update);
    return () => {
      target.removeEventListener('resize', update);
      target.removeEventListener('scroll', update);
    };
  }, []);

  return area;
}
