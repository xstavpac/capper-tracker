"use client";

// The Catalog Import automation banner, built from Stav's reference picture: his robot, the measured positions,
// proportions and type. Every coordinate is in the picture's 2144 x 487 banner box, scaled by --s (container query
// units), so it holds at any desktop width. Below 760px it stacks: robot and message on top, the endpoint and button
// below.
//
// The status pill reads the user's real tokens (see lib/bot-banner-status.ts): it never says picks are arriving
// until a token has actually been used. The copy button copies the real endpoint; the button opens the real setup
// drawer.
import { useEffect, useState, type CSSProperties } from "react";
import { BOT_API_URL } from "@/lib/bot-guide-content";
import { botBannerCta, botBannerLabel, type BotBannerState } from "@/lib/bot-banner-status";
import dynamic from "next/dynamic";
import { bannerInterTight, bannerPoppins } from "@/components/import/bot-banner-fonts";
import styles from "./bot-automation-banner.module.css";

// The drawer's code (and the bot instructions it copies) loads only when someone opens it.
const BotSetupDrawer = dynamic(() => import("@/components/import/bot-setup-drawer").then((m) => m.BotSetupDrawer), { ssr: false });

const POPPINS = "var(--bvb-poppins, 'Poppins'), sans-serif";
const INTER = "var(--bvb-inter-tight, 'Inter Tight'), sans-serif";

// Pill colors per state: green when ready or receiving, yellow while waiting for the first pick, a quiet blue once a
// token has gone a day without sending.
const PILL: Record<BotBannerState, { bg: string; fg: string; dot: string }> = {
  none: { bg: "#73e4bb", fg: "#071a2e", dot: "#126c4f" },
  token: { bg: "#ffd98a", fg: "#3d2600", dot: "#a86400" },
  receiving: { bg: "#73e4bb", fg: "#071a2e", dot: "#126c4f" },
  quiet: { bg: "#c3d7fa", fg: "#1c3260", dot: "#4b679c" },
};

// The chip row's look, measured from the picture.
const CHIP_BG = "rgba(246,250,255,0.92)";
const CHIP_SHADOW = "0 calc(var(--s, 1px) * 2) calc(var(--s, 1px) * 8) rgba(37,99,235,0.10)";

function TelegramMark({ size }: { size: string | number }) {
  return (
    <svg aria-hidden="true" style={{ width: size, height: size }} viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="12" fill="#2aa3dd" />
      <path d="M5.3 11.7 17.6 7c.6-.2 1.1.2.9.9l-2.1 9.8c-.1.6-.8.9-1.3.5l-3.1-2.3-1.6 1.5c-.2.2-.4.2-.6.1l.2-3.2 5.8-5.3c.2-.2 0-.4-.3-.2l-7.2 4.5-3.1-1c-.6-.2-.6-.7.1-1Z" fill="#ffffff" />
    </svg>
  );
}
function DiscordMark({ width, height }: { width: string | number; height: string | number }) {
  return (
    <svg aria-hidden="true" style={{ width, height }} viewBox="6.3 7.8 11.4 9.9">
      <path d="M7.4 16.4c2.9 1.6 6.3 1.6 9.2 0 .5-2.6.2-5.2-1-7.6a7.7 7.7 0 0 0-2.2-.7l-.3.6a7.6 7.6 0 0 0-2.2 0l-.3-.6c-.8.1-1.5.4-2.2.7-1.2 2.4-1.5 5-1 7.6Z" fill="#5865F2" />
      <ellipse cx="9.9" cy="12.6" rx="1.05" ry="1.15" fill="#ffffff" />
      <ellipse cx="14.1" cy="12.6" rx="1.05" ry="1.15" fill="#ffffff" />
    </svg>
  );
}
function XMark({ size }: { size: string | number }) {
  return (
    <svg aria-hidden="true" style={{ width: size, height: size }} viewBox="0 0 24 24">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" fill="#1c2138" />
    </svg>
  );
}

export type BotAutomationBannerProps = {
  state: BotBannerState;
  lastUsedAtIso: string | null;
  nowMs: number;
  hasToken: boolean;
};

export function BotAutomationBanner({ state, lastUsedAtIso, nowMs, hasToken }: BotAutomationBannerProps) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const label = botBannerLabel(state, lastUsedAtIso ? new Date(lastUsedAtIso) : null, nowMs);
  const cta = botBannerCta(state);
  const { bg: badgeBg, fg: badgeFg, dot: badgeDot } = PILL[state];
  const isReady = state === "none";
  const isWaiting = state === "token" || state === "quiet";
  const isReceiving = state === "receiving";

  useEffect(() => {
    if (!copied) return;
    const t = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(t);
  }, [copied]);

  const onCopy = () => {
    navigator.clipboard?.writeText(BOT_API_URL).then(
      () => setCopied(true),
      () => setCopied(false)
    );
  };
  const onOpen = () => setOpen(true);

  return (
    <div className={styles.wrap + " mt-5 " + bannerPoppins.variable + " " + bannerInterTight.variable}>
      <section aria-labelledby="bot-banner-title" className={styles.wide} style={{ '--s': 'calc(100cqw / 2144)', position: 'relative', width: 'calc(var(--s) * 2144)', height: 'calc(var(--s) * 487)', boxSizing: 'border-box', borderRadius: 'calc(var(--s) * 74)', border: 'calc(var(--s) * 2.5) solid #8fb8fb', background: 'linear-gradient(136deg, rgba(255,255,255,0) 55%, rgba(255,255,255,0.75) 56.8%, rgba(255,255,255,0) 58.4%, rgba(255,255,255,0) 59.6%, rgba(255,255,255,0.45) 60.4%, rgba(255,255,255,0) 61.4%), radial-gradient(ellipse 9% 45% at 64.5% 0%, rgba(140,186,250,0.6), rgba(140,186,250,0) 100%), radial-gradient(ellipse 30% 70% at 33% 45%, rgba(255,255,255,0.45), rgba(255,255,255,0) 70%), radial-gradient(ellipse 32% 85% at 84% 50%, rgba(160,198,250,0.42), rgba(160,198,250,0) 75%), linear-gradient(90deg, rgba(140,184,250,0.42) 0%, rgba(140,184,250,0.3) 16%, rgba(140,184,250,0.2) 19.5%, rgba(140,184,250,0.08) 22%, rgba(140,184,250,0) 25.5%), linear-gradient(180deg, #e6effd 0%, #dfecfd 30%, #d6e6fd 60%, #e0ecfd 100%)', boxShadow: '0 0 0 calc(var(--s) * 4) rgba(214,232,254,0.7), 0 calc(var(--s) * 24) calc(var(--s) * 60) calc(var(--s) * -20) rgba(37,99,235,0.35), inset 0 calc(var(--s) * 2) 0 rgba(255,255,255,0.9)', overflow: 'hidden', color: '#071537' } as CSSProperties}>
        {/* eslint-disable-next-line @next/next/no-img-element -- fixed 25 KB local asset, sized in place; next/image would add image-optimization usage */}
        <img width={408} height={481} decoding="async" src="/bot/robot.webp" alt="Friendly white robot with glowing blue eyes" style={{ position: 'absolute', left: 'calc(var(--s) * 0.5)', top: 'calc(var(--s) * 0.5)', width: 'calc(var(--s) * 408)', height: 'calc(var(--s) * 481)' }} />
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 416)', top: 'calc(var(--s) * 54)', width: 'calc(var(--s) * 218)', height: 'calc(var(--s) * 40)', borderRadius: '999px', background: '#77e2bf', boxShadow: '0 0 calc(var(--s) * 10) rgba(119,226,191,0.55)' }} />
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 423)', top: 'calc(var(--s) * 59)', width: 'calc(var(--s) * 30)', height: 'calc(var(--s) * 30)', borderRadius: '50%', background: '#126c4f', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><svg style={{ width: 'calc(var(--s) * 16)', height: 'calc(var(--s) * 18)' }} viewBox="0 0 16 18" fill="#d6fbea"><path d="M9.6 0 1.5 10.2h5.3L5.6 18l8.9-10.9H9.1z"/></svg></span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 462)', top: 'calc(var(--s) * 61)', fontFamily: POPPINS, fontWeight: '700', fontSize: 'calc(var(--s) * 22.54)', letterSpacing: 'calc(var(--s) * -0.46)', lineHeight: '1', whiteSpace: 'nowrap', color: '#055624' }}>AUTOMATION</span>
        {/* The places a bot can read picks from, as examples (the picture's chip row): Telegram, Discord, X and more. */}
        <span role="img" aria-label="For example Telegram, Discord, X and more" style={{ position: 'absolute', left: 0, top: 0 }}>
          <span style={{ position: 'absolute', left: 'calc(var(--s) * 655)', top: 'calc(var(--s) * 49)', width: 'calc(var(--s) * 50)', height: 'calc(var(--s) * 50)', borderRadius: '50%', background: CHIP_BG, boxShadow: CHIP_SHADOW, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><TelegramMark size='calc(var(--s) * 32)' /></span>
          <span style={{ position: 'absolute', left: 'calc(var(--s) * 716)', top: 'calc(var(--s) * 49)', width: 'calc(var(--s) * 50)', height: 'calc(var(--s) * 50)', borderRadius: '50%', background: CHIP_BG, boxShadow: CHIP_SHADOW, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><DiscordMark width='calc(var(--s) * 34)' height='calc(var(--s) * 30)' /></span>
          <span style={{ position: 'absolute', left: 'calc(var(--s) * 776)', top: 'calc(var(--s) * 49)', width: 'calc(var(--s) * 50)', height: 'calc(var(--s) * 50)', borderRadius: '50%', background: CHIP_BG, boxShadow: CHIP_SHADOW, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><XMark size='calc(var(--s) * 26)' /></span>
          <span style={{ position: 'absolute', left: 'calc(var(--s) * 841)', top: 'calc(var(--s) * 54)', width: 'calc(var(--s) * 105)', height: 'calc(var(--s) * 40)', borderRadius: '999px', background: CHIP_BG, boxShadow: CHIP_SHADOW }} />
          <svg aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 852)', top: 'calc(var(--s) * 68.5)', width: 'calc(var(--s) * 11)', height: 'calc(var(--s) * 11)' }} viewBox="0 0 12 12" fill="none" stroke="#5476b0" strokeWidth="1.9" strokeLinecap="round"><path d="M6 1v10M1 6h10" /></svg>
          <span style={{ position: 'absolute', left: 'calc(var(--s) * 873.5)', top: 'calc(var(--s) * 65)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 18.6)', letterSpacing: 'calc(var(--s) * -0.5)', lineHeight: '1', whiteSpace: 'nowrap', color: '#112d67' }}>More...</span>
        </span>
        <h2 id="bot-banner-title" style={{ position: 'absolute', left: 'calc(var(--s) * 413)', top: 'calc(var(--s) * 105)', margin: '0', fontFamily: POPPINS, fontWeight: '700', fontSize: 'calc(var(--s) * 57.2)', letterSpacing: 'calc(var(--s) * -0.897472527472531)', lineHeight: '1', whiteSpace: 'nowrap', color: '#071537' }}>Let your picks come to you.</h2>
        <p style={{ position: 'absolute', left: 'calc(var(--s) * 414.5)', top: 'calc(var(--s) * 181.5)', margin: '0', fontFamily: INTER, fontWeight: '600', fontSize: 'calc(var(--s) * 39.86)', lineHeight: 'calc(var(--s) * 49)', whiteSpace: 'nowrap', color: '#2b4479' }}><span style={{ letterSpacing: 'calc(var(--s) * -2.21)' }}>Connect an automated pick scraper and have your picks</span><br /><span style={{ letterSpacing: 'calc(var(--s) * -1.24)' }}>delivered directly to BettingView.</span></p>
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 414.0)', top: 'calc(var(--s) * 323.5)', width: 'calc(var(--s) * 99)', height: 'calc(var(--s) * 99)', boxSizing: 'border-box', borderRadius: '50%', background: '#b3d2fd', border: 'calc(var(--s) * 3) solid rgba(247,251,255,0.95)', boxShadow: '0 calc(var(--s) * 6) calc(var(--s) * 14) rgba(37,99,235,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><svg transform="translate(-2 -2)" style={{ width: 'calc(var(--s) * 57)', height: 'calc(var(--s) * 57)' }} viewBox="0 0 24 24" fill="none" stroke="#1a5cf8" strokeWidth="2.6" strokeLinecap="round"><circle cx="10" cy="10" r="6.4"/><path d="m14.8 14.8 5.4 5.4"/></svg></span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 532)', top: 'calc(var(--s) * 336)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 35.62)', letterSpacing: 'calc(var(--s) * -3)', lineHeight: '1', whiteSpace: 'nowrap', color: '#0a1638' }}>Discover</span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 532)', top: 'calc(var(--s) * 382.5)', fontFamily: INTER, fontWeight: '500', fontSize: 'calc(var(--s) * 30.14)', letterSpacing: 'calc(var(--s) * -2.039230769230769)', lineHeight: '1', whiteSpace: 'nowrap', color: '#3a548c' }}>Find new picks</span>
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 743)', top: 'calc(var(--s) * 336)', width: 'calc(var(--s) * 2.5)', height: 'calc(var(--s) * 80)', background: '#5587f2' }} />
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 778.5)', top: 'calc(var(--s) * 323.5)', width: 'calc(var(--s) * 99)', height: 'calc(var(--s) * 99)', boxSizing: 'border-box', borderRadius: '50%', background: '#b3d2fd', border: 'calc(var(--s) * 3) solid rgba(247,251,255,0.95)', boxShadow: '0 calc(var(--s) * 6) calc(var(--s) * 14) rgba(37,99,235,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><svg transform="translate(-2 -2)" style={{ width: 'calc(var(--s) * 57)', height: 'calc(var(--s) * 57)' }} viewBox="0 0 24 24" fill="none" stroke="#1a5cf8" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5h16m0 0-4-4m4 4-4 4"/><path d="M20.5 15.5h-16m0 0 4-4m-4 4 4 4"/></svg></span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 893)', top: 'calc(var(--s) * 336)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 35.62)', letterSpacing: 'calc(var(--s) * -2.85)', lineHeight: '1', whiteSpace: 'nowrap', color: '#0a1638' }}>Transfer</span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 894)', top: 'calc(var(--s) * 382.5)', fontFamily: INTER, fontWeight: '500', fontSize: 'calc(var(--s) * 30.14)', letterSpacing: 'calc(var(--s) * -2.124705882352941)', lineHeight: '1', whiteSpace: 'nowrap', color: '#3a548c' }}>Send automatically</span>
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 1153)', top: 'calc(var(--s) * 336)', width: 'calc(var(--s) * 2.5)', height: 'calc(var(--s) * 80)', background: '#5587f2' }} />
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 1190.0)', top: 'calc(var(--s) * 323.5)', width: 'calc(var(--s) * 99)', height: 'calc(var(--s) * 99)', boxSizing: 'border-box', borderRadius: '50%', background: '#b3d2fd', border: 'calc(var(--s) * 3) solid rgba(247,251,255,0.95)', boxShadow: '0 calc(var(--s) * 6) calc(var(--s) * 14) rgba(37,99,235,0.12)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><svg transform="translate(-2 -2)" style={{ width: 'calc(var(--s) * 58)', height: 'calc(var(--s) * 58)' }} viewBox="0 0 24 24" fill="#1a5cf8"><rect x="2.5" y="13" width="5" height="8.5" rx="1.3"/><rect x="9.5" y="9" width="5" height="12.5" rx="1.3"/><rect x="16.5" y="4" width="5" height="17.5" rx="1.3"/></svg></span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 1307)', top: 'calc(var(--s) * 335.5)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 35.62)', letterSpacing: 'calc(var(--s) * -3.71)', lineHeight: '1', whiteSpace: 'nowrap', color: '#0a1638' }}>Track</span>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 1308)', top: 'calc(var(--s) * 382.5)', fontFamily: INTER, fontWeight: '500', fontSize: 'calc(var(--s) * 30.14)', letterSpacing: 'calc(var(--s) * -2.1961538461538463)', lineHeight: '1', whiteSpace: 'nowrap', color: '#3a548c' }}>Appear on Live</span>
        <span aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 1560)', top: 'calc(var(--s) * 64)', width: 'calc(var(--s) * 3)', height: 'calc(var(--s) * 371)', background: '#1f58bc' }} />
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 1613)', top: 'calc(var(--s) * 97)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 30.14)', letterSpacing: 'calc(var(--s) * -1.69)', lineHeight: '1', whiteSpace: 'nowrap', color: '#071537' }}>Your ingest endpoint</span>
        <span style={{ position: 'absolute', right: 'calc(var(--s) * 36)', top: 'calc(var(--s) * 95)', height: 'calc(var(--s) * 36)', boxSizing: 'border-box', display: 'flex', alignItems: 'center', gap: 'calc(var(--s) * 9)', padding: '0 calc(var(--s) * 12) 0 calc(var(--s) * 5)', borderRadius: '999px', background: badgeBg, whiteSpace: 'nowrap' }}>
          <span aria-hidden="true" style={{ width: 'calc(var(--s) * 26)', height: 'calc(var(--s) * 26)', borderRadius: '50%', background: badgeDot, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{isReady && (<svg style={{ width: 'calc(var(--s) * 14)', height: 'calc(var(--s) * 14)' }} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5"/></svg>)}{isWaiting && (<svg style={{ width: 'calc(var(--s) * 15)', height: 'calc(var(--s) * 15)' }} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="3.4" strokeLinecap="round"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/></svg>)}{isReceiving && (<span style={{ width: 'calc(var(--s) * 9)', height: 'calc(var(--s) * 9)', borderRadius: '50%', background: '#ffffff' }} />)}</span>
          <span style={{ fontFamily: INTER, fontWeight: '600', fontSize: 'calc(var(--s) * 19.4)', letterSpacing: 'calc(var(--s) * -0.25)', lineHeight: '1', position: 'relative', top: 'calc(var(--s) * -1)', color: badgeFg }}>{label}</span>
        </span>
        <button type="button" onClick={onCopy} aria-label={copied ? "Copied the BettingView Ingest API address" : "Copy the BettingView Ingest API address"} title={BOT_API_URL} style={{ position: 'absolute', left: 'calc(var(--s) * 1615)', top: 'calc(var(--s) * 164)', width: 'calc(var(--s) * 491)', height: 'calc(var(--s) * 86)', padding: '0', border: '0', borderRadius: 'calc(var(--s) * 24)', background: 'rgba(246,249,254,0.96)', boxShadow: '0 calc(var(--s) * 2) calc(var(--s) * 10) rgba(37,99,235,0.08)', cursor: 'pointer' }}>
          <svg aria-hidden="true" style={{ position: 'absolute', left: 'calc(var(--s) * 450)', top: 'calc(var(--s) * 26)', width: 'calc(var(--s) * 31)', height: 'calc(var(--s) * 34)' }} viewBox="0 0 24 26" fill="none" stroke="#1a5cf8" strokeWidth="2.7" strokeLinejoin="round"><rect x="8" y="6.5" width="12.5" height="16.5" rx="2.6" fill="#dbe7fe"/><path d="M15.5 3H6.6A2.6 2.6 0 0 0 4 5.6v12.9"/></svg>
        </button>
        <span style={{ position: 'absolute', left: 'calc(var(--s) * 1636)', top: 'calc(var(--s) * 189)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 31.51)', letterSpacing: 'calc(var(--s) * -1.21)', lineHeight: '1', whiteSpace: 'nowrap', color: '#071537', pointerEvents: 'none' }}>{copied ? "Copied" : "BettingView Ingest API"}</span>
        <button type="button" onClick={onOpen} aria-haspopup="dialog" style={{ position: 'absolute', left: 'calc(var(--s) * 1615)', top: 'calc(var(--s) * 291)', width: 'calc(var(--s) * 491)', height: 'calc(var(--s) * 116)', boxSizing: 'border-box', borderRadius: 'calc(var(--s) * 30)', background: 'linear-gradient(180deg, #1a64fc 0%, #1259fb 30%, #1157fa 100%)', boxShadow: '0 calc(var(--s) * 14) calc(var(--s) * 30) calc(var(--s) * -12) rgba(18,89,251,0.6), inset 0 calc(var(--s) * 2) 0 rgba(255,255,255,0.18)', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 'calc(var(--s) * 14)', border: '0', padding: '0', cursor: 'pointer' }}>
          <span style={{ position: 'relative', top: 'calc(var(--s) * -3)', fontFamily: INTER, fontWeight: '700', fontSize: 'calc(var(--s) * 31.08)', letterSpacing: 'calc(var(--s) * -0.16)', lineHeight: '1', whiteSpace: 'nowrap', color: '#ffffff' }}>{cta}</span>
          <svg aria-hidden="true" style={{ position: 'relative', top: 'calc(var(--s) * 2)', width: 'calc(var(--s) * 28)', height: 'calc(var(--s) * 28)', flexShrink: '0' }} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h15m-6-6 6 6-6 6"/></svg>
        </button>
        </section>

      <NarrowBanner
        label={label}
        cta={cta}
        pill={PILL[state]}
        isReady={isReady}
        isWaiting={isWaiting}
        isReceiving={isReceiving}
        copied={copied}
        onCopy={onCopy}
        onOpen={onOpen}
      />
      {open && <BotSetupDrawer hasToken={hasToken} onClose={() => setOpen(false)} />}
    </div>
  );
}

// The phone layout (container under 760px): the same pieces, stacked. Robot and message on top, the endpoint and
// button below.
function NarrowBanner({
  label,
  cta,
  pill,
  isReady,
  isWaiting,
  isReceiving,
  copied,
  onCopy,
  onOpen,
}: {
  label: string;
  cta: string;
  pill: { bg: string; fg: string; dot: string };
  isReady: boolean;
  isWaiting: boolean;
  isReceiving: boolean;
  copied: boolean;
  onCopy: () => void;
  onOpen: () => void;
}) {
  const features: { title: string; sub: string; icon: JSX.Element }[] = [
    { title: "Discover", sub: "Find new picks", icon: <SearchGlyph /> },
    { title: "Transfer", sub: "Send automatically", icon: <TransferGlyph /> },
    { title: "Track", sub: "Appear on Live", icon: <BarsGlyph /> },
  ];
  return (
    <section
      aria-labelledby="bot-banner-title-narrow"
      className={styles.narrow}
      style={{
        position: "relative",
        overflow: "hidden",
        borderRadius: 28,
        border: "1.5px solid #8fb8fb",
        background:
          "linear-gradient(136deg, rgba(255,255,255,0) 60%, rgba(255,255,255,0.6) 62%, rgba(255,255,255,0) 64%), linear-gradient(90deg, rgba(140,184,250,0.42) 0%, rgba(140,184,250,0) 45%), linear-gradient(180deg, #e6effd 0%, #dfecfd 30%, #d6e6fd 60%, #e0ecfd 100%)",
        boxShadow: "0 0 0 3px rgba(214,232,254,0.7), 0 14px 34px -16px rgba(37,99,235,0.35)",
        padding: "14px 14px 16px",
        color: "#071537",
      }}
    >
      <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
        {/* eslint-disable-next-line @next/next/no-img-element -- fixed 25 KB local asset, sized in place; next/image would add image-optimization usage */}
        <img src="/bot/robot.webp" alt="Friendly white robot with glowing blue eyes" width={84} height={99} decoding="async" style={{ flexShrink: 0, width: 84, height: 99, marginLeft: -6, marginTop: -4 }} />
        <div style={{ minWidth: 0 }}>
          <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 24, padding: "0 10px 0 4px", borderRadius: 999, background: "#77e2bf" }}>
            <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: "50%", background: "#126c4f", display: "flex", alignItems: "center", justifyContent: "center" }}>
              <svg style={{ width: 9, height: 11 }} viewBox="0 0 16 18" fill="#d6fbea"><path d="M9.6 0 1.5 10.2h5.3L5.6 18l8.9-10.9H9.1z" /></svg>
            </span>
            <span style={{ fontFamily: POPPINS, fontWeight: 700, fontSize: 12.5, letterSpacing: -0.2, lineHeight: 1, color: "#055624" }}>AUTOMATION</span>
          </span>
          <span role="img" aria-label="For example Telegram, Discord, X and more" style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
            {[<TelegramMark key="t" size={17} />, <DiscordMark key="d" width={18} height={16} />, <XMark key="x" size={14} />].map((mark) => (
              <span key={mark.key} style={{ width: 28, height: 28, borderRadius: "50%", background: CHIP_BG, boxShadow: "0 1px 4px rgba(37,99,235,0.10)", display: "inline-flex", alignItems: "center", justifyContent: "center" }}>
                {mark}
              </span>
            ))}
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4, height: 24, padding: "0 9px", borderRadius: 999, background: CHIP_BG, boxShadow: "0 1px 4px rgba(37,99,235,0.10)", fontFamily: INTER, fontWeight: 700, fontSize: 11.5, color: "#112d67" }}>
              <svg aria-hidden="true" style={{ width: 7, height: 7 }} viewBox="0 0 12 12" fill="none" stroke="#5476b0" strokeWidth="2.2" strokeLinecap="round"><path d="M6 1v10M1 6h10" /></svg>
              More...
            </span>
          </span>
          </div>
          <h2 id="bot-banner-title-narrow" style={{ margin: "8px 0 0", fontFamily: POPPINS, fontWeight: 700, fontSize: 21, letterSpacing: -0.4, lineHeight: 1.15, color: "#071537" }}>
            Let your picks come to you.
          </h2>
          <p style={{ margin: "6px 0 0", fontFamily: INTER, fontWeight: 600, fontSize: 14.5, lineHeight: 1.35, letterSpacing: -0.4, color: "#2b4479" }}>
            Connect an automated pick scraper and have your picks delivered directly to BettingView.
          </p>
        </div>
      </div>
      <ul style={{ listStyle: "none", margin: "14px 0 0", padding: 0, display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 8 }}>
        {features.map((f) => (
          <li key={f.title} style={{ display: "flex", flexDirection: "column", alignItems: "center", textAlign: "center", gap: 4 }}>
            <span aria-hidden="true" style={{ width: 40, height: 40, boxSizing: "border-box", borderRadius: "50%", background: "#b3d2fd", border: "2px solid rgba(247,251,255,0.95)", display: "flex", alignItems: "center", justifyContent: "center" }}>
              {f.icon}
            </span>
            <span style={{ fontFamily: INTER, fontWeight: 700, fontSize: 14, letterSpacing: -0.5, lineHeight: 1.1, color: "#0a1638" }}>{f.title}</span>
            <span style={{ fontFamily: INTER, fontWeight: 500, fontSize: 12.5, letterSpacing: -0.4, lineHeight: 1.15, color: "#3a548c" }}>{f.sub}</span>
          </li>
        ))}
      </ul>
      <div style={{ marginTop: 14, paddingTop: 12, borderTop: "2px solid rgba(31,88,188,0.35)" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontFamily: INTER, fontWeight: 700, fontSize: 15, letterSpacing: -0.6, color: "#071537" }}>Your ingest endpoint</span>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, height: 24, padding: "0 9px 0 3px", borderRadius: 999, background: pill.bg }}>
            <span aria-hidden="true" style={{ width: 18, height: 18, borderRadius: "50%", background: pill.dot, display: "flex", alignItems: "center", justifyContent: "center" }}>
              {isReady && (
                <svg style={{ width: 10, height: 10 }} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round"><path d="m5 12.5 4.5 4.5L19 7.5" /></svg>
              )}
              {isWaiting && (
                <svg style={{ width: 11, height: 11 }} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="3.4" strokeLinecap="round"><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></svg>
              )}
              {isReceiving && <span style={{ width: 6, height: 6, borderRadius: "50%", background: "#ffffff" }} />}
            </span>
            <span style={{ fontFamily: INTER, fontWeight: 600, fontSize: 12.5, lineHeight: 1, color: pill.fg }}>{label}</span>
          </span>
        </div>
        <button
          type="button"
          onClick={onCopy}
          aria-label={copied ? "Copied the BettingView Ingest API address" : "Copy the BettingView Ingest API address"}
          title={BOT_API_URL}
          style={{ marginTop: 10, width: "100%", minHeight: 48, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, padding: "0 14px", border: 0, borderRadius: 14, background: "rgba(246,249,254,0.96)", boxShadow: "0 1px 6px rgba(37,99,235,0.08)", cursor: "pointer" }}
        >
          <span style={{ fontFamily: INTER, fontWeight: 700, fontSize: 16, letterSpacing: -0.6, color: "#071537" }}>{copied ? "Copied" : "BettingView Ingest API"}</span>
          <svg aria-hidden="true" style={{ width: 18, height: 20, flexShrink: 0 }} viewBox="0 0 24 26" fill="none" stroke="#1a5cf8" strokeWidth="2.7" strokeLinejoin="round"><rect x="8" y="6.5" width="12.5" height="16.5" rx="2.6" fill="#dbe7fe" /><path d="M15.5 3H6.6A2.6 2.6 0 0 0 4 5.6v12.9" /></svg>
        </button>
        <button
          type="button"
          onClick={onOpen}
          aria-haspopup="dialog"
          style={{ marginTop: 10, width: "100%", minHeight: 56, display: "flex", alignItems: "center", justifyContent: "center", gap: 8, border: 0, borderRadius: 16, background: "linear-gradient(180deg, #1a64fc 0%, #1259fb 30%, #1157fa 100%)", boxShadow: "0 10px 22px -10px rgba(18,89,251,0.6)", cursor: "pointer" }}
        >
          <span style={{ fontFamily: INTER, fontWeight: 700, fontSize: 17, color: "#ffffff" }}>{cta}</span>
          <svg aria-hidden="true" style={{ width: 17, height: 17 }} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="2.7" strokeLinecap="round" strokeLinejoin="round"><path d="M4 12h15m-6-6 6 6-6 6" /></svg>
        </button>
      </div>
    </section>
  );
}

function SearchGlyph() {
  return (
    <svg style={{ width: 22, height: 22 }} viewBox="0 0 24 24" fill="none" stroke="#1a5cf8" strokeWidth="2.6" strokeLinecap="round"><circle cx="10" cy="10" r="6.4" /><path d="m14.8 14.8 5.4 5.4" /></svg>
  );
}
function TransferGlyph() {
  return (
    <svg style={{ width: 22, height: 22 }} viewBox="0 0 24 24" fill="none" stroke="#1a5cf8" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M3.5 8.5h16m0 0-4-4m4 4-4 4" /><path d="M20.5 15.5h-16m0 0 4-4m-4 4 4 4" /></svg>
  );
}
function BarsGlyph() {
  return (
    <svg style={{ width: 22, height: 22 }} viewBox="0 0 24 24" fill="#1a5cf8"><rect x="2.5" y="13" width="5" height="8.5" rx="1.3" /><rect x="9.5" y="9" width="5" height="12.5" rx="1.3" /><rect x="16.5" y="4" width="5" height="17.5" rx="1.3" /></svg>
  );
}
