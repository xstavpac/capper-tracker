-- The team modal's last-10 chips: one letter per game, oldest -> newest (W / L / O = NHL OT or shootout loss /
-- T = tie). Written by the team-data cron's profiles step. Additive, nullable: existing rows read null until
-- the next profiles run.

-- AlterTable
ALTER TABLE "team_profile_snapshots" ADD COLUMN "last10Results" TEXT;
