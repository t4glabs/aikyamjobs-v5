import Image from "next/image";

interface Props {
  /** "light" for white/paper backgrounds, "dark" for the ink footer. */
  tone?: "light" | "dark";
  /** Hide the words on narrow screens so the tile stands alone (header). */
  collapse?: boolean;
}

/**
 * The aikyam jobs logo, per the aikyam brand sheet (logos.folktaler.com):
 * the rust tile with a white "a" (paper tile with an ink "a" on dark), then
 * the words 8px away. "aikyam" is weight 600 in the text colour; "jobs" is
 * weight 300 in #6B635E on light and #BDB5AC on dark. Always lower case,
 * never stacked. Tile files are the sheet's own, used as-is.
 */
export default function BrandLockup({ tone = "light", collapse = false }: Props) {
  const dark = tone === "dark";
  return (
    <span className="inline-flex items-center gap-2">
      <Image
        src={dark ? "/logo/aikyam-jobs-tile-dark.svg" : "/logo/aikyam-jobs-tile.svg"}
        alt=""
        width={32}
        height={32}
        className="block h-8 w-8 flex-none"
        unoptimized
      />
      <span
        className={`${collapse ? "hidden min-[520px]:inline" : "inline"} whitespace-nowrap text-[22px] leading-8 font-semibold ${
          dark ? "text-white" : "text-foreground"
        }`}
      >
        aikyam <span className={`font-light ${dark ? "text-[#BDB5AC]" : "text-[#6B635E]"}`}>jobs</span>
      </span>
    </span>
  );
}
