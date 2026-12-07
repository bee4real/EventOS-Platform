// The live camera viewfinder for scanning QR tickets (QR-06). `qr-scanner` (pinned 1.4.2,
// Stage 11 D3) is loaded only here, by dynamic import, so no other screen downloads it.
//
// Safeguard 3: the camera is released whenever this component unmounts: leaving the
// scanner, signing out, losing the session (401) or losing access (the page swaps the
// camera for a notice). Release means stopping the scanner, destroying it and stopping
// every track of the stream, even if start() was still in progress.
import { CameraOff } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { cameraFailure } from './camera-failure.js';

function stopTracks(video) {
  const stream = video?.srcObject;
  if (stream && typeof stream.getTracks === 'function') {
    stream.getTracks().forEach((track) => track.stop());
  }
  if (video) video.srcObject = null;
}

export function QrCamera({ onDecode, onFailure, label = 'Camera viewfinder', children }) {
  const videoRef = useRef(null);
  const [starting, setStarting] = useState(true);
  const decode = useEffectEvent((value) => onDecode(value));
  const fail = useEffectEvent((reason) => onFailure(reason));

  useEffect(() => {
    const video = videoRef.current;
    let scanner = null;
    let released = false;

    const release = () => {
      released = true;
      try {
        scanner?.stop();
        scanner?.destroy();
      } catch {
        // Already stopped.
      }
      scanner = null;
      stopTracks(video);
    };

    (async () => {
      if (window.isSecureContext === false || !navigator.mediaDevices?.getUserMedia) {
        fail(window.isSecureContext === false ? 'insecure' : 'no_camera');
        return;
      }
      try {
        const { default: QrScanner } = await import('qr-scanner');
        if (released) return;
        scanner = new QrScanner(video, (result) => decode(result.data), {
          returnDetailedScanResult: true,
          preferredCamera: 'environment',
          maxScansPerSecond: 8,
        });
        await scanner.start();
        // Unmounted while the camera was starting: release what start() just opened.
        if (released) release();
        else setStarting(false);
      } catch (error) {
        if (released) return;
        release();
        fail(cameraFailure(error));
      }
    })();

    return release;
  }, []);

  return (
    <div className="relative aspect-3/4 w-full overflow-hidden rounded-3xl bg-elevated sm:aspect-4/3">
      <video
        ref={videoRef}
        muted
        playsInline
        aria-label={label}
        className="absolute inset-0 size-full object-cover"
      />
      {/* Viewfinder: corner marks show where to hold the ticket. */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 grid place-items-center"
      >
        <div className="relative size-[62%] max-h-72 max-w-72">
          {[
            'top-0 left-0 border-t-4 border-l-4',
            'top-0 right-0 border-t-4 border-r-4',
            'bottom-0 left-0 border-b-4 border-l-4',
            'right-0 bottom-0 border-r-4 border-b-4',
          ].map((corner) => (
            <span key={corner} className={`absolute size-10 rounded-sm border-accent ${corner}`} />
          ))}
        </div>
      </div>
      {starting && (
        <p className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-card px-3 py-1.5 text-sm font-semibold whitespace-nowrap text-foreground">
          <CameraOff className="size-4 animate-pulse text-accent-strong" aria-hidden="true" />
          Starting camera…
        </p>
      )}
      {children}
    </div>
  );
}
