import React from "react";
import Image from "next/image";
import { convertFileSrc } from "@tauri-apps/api/core";

interface LogoProps {
  isCollapsed: boolean;
  doodlePath?: string | null;
  doodleDate?: string | null;
}

export function LogoMark({ className = "w-7 h-7" }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      <rect width="512" height="512" rx="112" fill="#141618" />
      <rect
        x="4"
        y="4"
        width="504"
        height="504"
        rx="108"
        stroke="#FFFFFF"
        strokeOpacity="0.14"
        strokeWidth="8"
      />
      <rect x="113" y="134" width="38" height="244" rx="19" fill="#F5F4F0" />
      <rect x="175" y="168" width="38" height="130" rx="19" fill="#F5F4F0" />
      <rect x="237" y="214" width="38" height="128" rx="19" fill="#FF551A" />
      <rect x="299" y="168" width="38" height="130" rx="19" fill="#F5F4F0" />
      <rect x="361" y="134" width="38" height="244" rx="19" fill="#F5F4F0" />
    </svg>
  );
}

export default function Logo({ isCollapsed, doodlePath, doodleDate }: LogoProps) {
  const [failedSrc, setFailedSrc] = React.useState<string | null>(null);
  const doodleSrc = doodlePath && doodleDate
    ? `${convertFileSrc(doodlePath)}?d=${doodleDate}`
    : null;

  if (!isCollapsed) {
    return (
      <span className="font-semibold text-sm tracking-tight text-foreground truncate">
        Meetily
      </span>
    );
  }

  return (
    <div className="flex items-center justify-center">
      {doodleSrc && doodleSrc !== failedSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={doodleSrc}
          alt="Meetily"
          width={34}
          height={34}
          className="w-8 h-8 object-contain rounded-lg"
          onError={() => setFailedSrc(doodleSrc)}
        />
      ) : (
        <Image
          src="/logo-collapsed.png"
          alt="Meetily"
          width={34}
          height={34}
          className="w-8 h-8 object-contain rounded-lg"
          priority
        />
      )}
    </div>
  );
}
