import { TeamLink } from "@/components/teams/team-link";

// "Away @ Home" where each name opens that team's profile (TeamLink's rules: pro leagues only, anything else is
// plain text). `away` / `home` are the full names it resolves; the labels are what is printed, when shorter.
// The vertical padding widens an inline name's tap area without moving the line.
export function TeamMatchup({ sportKey, away, home, awayLabel = away, homeLabel = home }: { sportKey: string; away: string; home: string; awayLabel?: string; homeLabel?: string }) {
  return (
    <>
      <TeamLink sportKey={sportKey} name={away} className="py-1.5">
        {awayLabel}
      </TeamLink>
      {" @ "}
      <TeamLink sportKey={sportKey} name={home} className="py-1.5">
        {homeLabel}
      </TeamLink>
    </>
  );
}
