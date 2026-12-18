// The landing page's soft blue backdrop: the looping wave video under a white scrim. Shared by the landing
// page and the sign-in page so the two always match. Children sit on top (z-10) and lay themselves out.
export function LandingBackdrop({ children, className = "" }: { children: React.ReactNode; className?: string }) {
  return (
    <main className={`relative flex flex-1 flex-col items-center justify-center overflow-hidden ${className}`}>
      {/* autoPlay+muted+loop+playsInline is what lets it autoplay everywhere (playsInline stops iOS Safari going
          fullscreen). Below 768px the crop shifts left to 10% so the wave curve shows instead of the flat centre. */}
      <video
        className="pointer-events-none absolute inset-0 h-full w-full object-cover object-center [@media(max-width:767px)]:object-[10%_50%]"
        src="/videos/homepage-background.mp4"
        poster="/videos/homepage-background-poster.jpg"
        autoPlay
        muted
        loop
        playsInline
        aria-hidden="true"
      />
      {/* Light scrim so dark text stays legible over the footage. */}
      <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-white/70" />
      <div className="relative z-10 flex w-full flex-col items-center">{children}</div>
    </main>
  );
}
