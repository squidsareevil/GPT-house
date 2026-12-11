/**
 * Swipeable photo strip: native horizontal scroll-snap (touch and trackpad swipe for free),
 * plus arrow buttons for mouse users. Broken images fall back to a drawn placeholder.
 */
import { useRef, useState } from "preact/hooks";
import type { Photo } from "../contract";
import { sentenceCase } from "../format";
import { ChevronLeft, ChevronRight, House } from "./Icons";

interface Props {
  photos: Photo[];
  alt: string;
  /** Cap for tiles; details shows them all. */
  max?: number;
  tall?: boolean;
}

export function PhotoCarousel({ photos, alt, max = 8, tall = false }: Props) {
  const shown = photos.slice(0, max);
  const track = useRef<HTMLDivElement>(null);
  const [index, setIndex] = useState(0);

  const go = (delta: number, e: Event) => {
    e.stopPropagation();
    const el = track.current;
    if (!el) return;
    const next = Math.max(0, Math.min(shown.length - 1, index + delta));
    el.scrollTo({ left: next * el.clientWidth, behavior: "smooth" });
  };

  const onScroll = () => {
    const el = track.current;
    if (el && el.clientWidth) setIndex(Math.round(el.scrollLeft / el.clientWidth));
  };

  if (!shown.length) {
    return (
      <div class={`photos ${tall ? "photos--tall" : ""}`}>
        <PhotoFallback />
      </div>
    );
  }

  const room = shown[index]?.room;
  return (
    <div class={`photos ${tall ? "photos--tall" : ""}`}>
      <div class="photos__track" ref={track} onScroll={onScroll}>
        {shown.map((p, i) => (
          <Img key={p.url} src={p.url} alt={`${alt}, photo ${i + 1}${p.room ? ` (${p.room})` : ""}`} eager={i === 0} />
        ))}
      </div>
      {shown.length > 1 && (
        <>
          <button type="button" class="photos__nav photos__nav--prev" aria-label="Previous photo" disabled={index === 0} onClick={(e) => go(-1, e)}>
            <ChevronLeft />
          </button>
          <button type="button" class="photos__nav photos__nav--next" aria-label="Next photo" disabled={index >= shown.length - 1} onClick={(e) => go(1, e)}>
            <ChevronRight />
          </button>
          <span class="photos__count">
            {index + 1}/{shown.length}
          </span>
        </>
      )}
      {room && <span class="photos__room">{sentenceCase(room)}</span>}
    </div>
  );
}

function Img({ src, alt, eager }: { src: string; alt: string; eager: boolean }) {
  const [broken, setBroken] = useState(false);
  if (broken) return <PhotoFallback />;
  return <img src={src} alt={alt} loading={eager ? "eager" : "lazy"} draggable={false} onError={() => setBroken(true)} />;
}

function PhotoFallback() {
  return (
    <div class="photos__fallback" role="img" aria-label="No photo">
      <House width={40} height={40} />
    </div>
  );
}
