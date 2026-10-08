import { useTranslation } from "react-i18next";
import najmahLogoFull from "@/assets/najmah-logo-full.png";
import SocialMediaIcons from "./SocialMediaIcons";
import { useSoundEffects } from "@/hooks/useSoundEffects";

/**
 * Sticky bottom advertisement placeholder.
 * Visual placeholder only — no ad scripts, no tracking.
 * Sits above the footer, full-width, max 90px tall, and never blocks
 * scrolling or clicks on the content behind it.
 * Shows the NajmaH star logo plus the brand's social icons inside the bar.
 */
const AdPlaceholder = () => {
  const { t } = useTranslation();
  const sfx = useSoundEffects();

  return (
    <div
      role="complementary"
      aria-label="Sponsored content area"
      className="sticky bottom-0 left-0 right-0 z-30 w-full pointer-events-none"
    >
      <div className="pointer-events-auto w-full max-h-[90px] min-h-[60px] flex flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-border bg-muted/80 backdrop-blur-sm px-4 py-2.5 text-xs sm:text-sm font-medium text-muted-foreground">
        <a
          href="/"
          aria-label={t("app.name", "NajmaH")}
          onMouseEnter={sfx.onMouseEnter}
          onClick={sfx.onClick}
          className="shrink-0"
        >
          <img
            src={najmahLogoFull}
            alt={t("app.name", "NajmaH")}
            className="h-9 sm:h-10 w-auto object-contain drop-shadow-md"
          />
        </a>
        <span className="tracking-wide uppercase">Sponsored Content Area</span>
        <SocialMediaIcons
          orientation="horizontal"
          size="sm"
          showPlaceholders
          className="!flex !flex-row !flex-wrap !justify-center !gap-1.5 bg-transparent"
        />
      </div>
    </div>
  );
};

export default AdPlaceholder;

export default AdPlaceholder;
