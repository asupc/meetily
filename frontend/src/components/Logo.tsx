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
      <span className="w-full text-lg text-center border rounded-full bg-blue-50 border-white font-semibold text-foreground mb-2 block dark:bg-blue-950/40">
        Meetily
      </span>
    );
  }

  return (
    <div className="flex items-center justify-center mb-2">
      {doodleSrc && doodleSrc !== failedSrc ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={doodleSrc}
          alt="Meetily"
          width={40}
          height={40}
          className="w-10 h-10 object-contain"
          onError={() => setFailedSrc(doodleSrc)}
        />
      ) : (
        <Image
          src="/logo-collapsed.png"
          alt="Meetily"
          width={40}
          height={40}
          className="object-contain"
          priority
        />
      )}
    </div>
  );
}
