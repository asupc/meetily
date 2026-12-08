import React from "react";
import Image from "next/image";
import { convertFileSrc } from "@tauri-apps/api/core";

interface LogoProps {
  isCollapsed: boolean;
  doodlePath?: string | null;
  doodleDate?: string | null;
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
