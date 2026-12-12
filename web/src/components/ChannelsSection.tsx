import { type FeatureFlags, featureEnabled } from "../lib/features.ts";
import type { SessionApi } from "../state/use-session.ts";
import { SlackChannelCard } from "./SlackChannelCard.tsx";
import { TelegramSection } from "./TelegramSection.tsx";

/**
 * Settings → Channels: the messaging bots this deployment runs
 * (bff/src/channels/). One section holding one block per channel, because the
 * gateway is one process and the two channels part company on two facts only —
 * Telegram approves a pairing code, Slack names an agent and a member list —
 * which is not enough divergence for two sections the operator has to find and
 * open separately.
 *
 * Which blocks exist is the compose tokens, same as everywhere else: a channel
 * with no token has no bot, so its block is absent rather than disabled, and the
 * BFF refuses its routes with a 404 that says the token is off.
 */
export function ChannelsSection({
  session,
  features,
}: {
  session: SessionApi;
  features?: FeatureFlags;
}) {
  const telegram = featureEnabled(features, "telegram");
  const slack = featureEnabled(features, "slack");
  // Exactly one off is the case worth a sentence: the section exists, and the other
  // half of what the operator has heard about is not in it. With both off the
  // section itself is not offered at all, so nothing here has to explain that.
  const off = telegram === slack ? null : telegram ? "Slack" : "Telegram";

  return (
    <>
      <p className="muted small pad">
        The place the assistant answers from without opening this app. Each one is here only when its
        compose token is on; what you save writes the gateway&apos;s own state files, so{" "}
        <code>letta channels</code> inside the gateway container and this screen are the same truth.
      </p>

      {telegram ? (
        <>
          <p className="section-note">Telegram</p>
          <TelegramSection session={session} />
        </>
      ) : null}

      {slack ? (
        <>
          <p className="section-note">Slack</p>
          <SlackChannelCard session={session} />
        </>
      ) : null}

      {off ? (
        <p className="small pad">
          {off} is not offered here: with no <code>{off.toLowerCase()}</code> token its block, its
          routes and its pairing screen do not exist.
        </p>
      ) : null}
    </>
  );
}
