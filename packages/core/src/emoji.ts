/* Slack sends emoji as shortcodes (":pray:", ":one:"), which a card must not
 * show as typed. The common ones become the emoji itself, number keycaps
 * become "1.", and anything else (a workspace's custom emoji, a skin tone) is
 * dropped: an unknown ":acme_logo:" is noise, not meaning. */

const EMOJI: Record<string, string> = {
  "+1": "👍", thumbsup: "👍", "-1": "👎", thumbsdown: "👎", ok_hand: "👌", pray: "🙏", clap: "👏",
  raised_hands: "🙌", wave: "👋", muscle: "💪", handshake: "🤝", point_right: "👉", point_up: "👆",
  point_down: "👇", raised_hand: "✋", crossed_fingers: "🤞", eyes: "👀", saluting_face: "🫡",
  slightly_smiling_face: "🙂", smile: "😄", smiley: "😃", grin: "😁", grinning: "😀", laughing: "😆",
  joy: "😂", rolling_on_the_floor_laughing: "🤣", sweat_smile: "😅", wink: "😉", blush: "😊",
  innocent: "😇", heart_eyes: "😍", sunglasses: "😎", smirk: "😏", relieved: "😌", upside_down_face: "🙃",
  thinking_face: "🤔", face_with_rolling_eyes: "🙄", exploding_head: "🤯", partying_face: "🥳",
  hugging_face: "🤗", money_mouth_face: "🤑", melting_face: "🫠", smiling_face_with_tear: "🥲",
  slightly_frowning_face: "🙁", disappointed: "😞", pensive: "😔", sob: "😭", cry: "😢", sweat: "😓",
  scream: "😱", grimacing: "😬", neutral_face: "😐", expressionless: "😑", clown_face: "🤡",
  smiling_imp: "😈", skull: "💀", see_no_evil: "🙈", shrug: "🤷", facepalm: "🤦", heart: "❤️",
  fire: "🔥", tada: "🎉", rocket: "🚀", star: "⭐", sparkles: "✨", "100": "💯", zap: "⚡", trophy: "🏆",
  medal: "🏅", gift: "🎁", bulb: "💡", white_check_mark: "✅", heavy_check_mark: "✔️", x: "❌",
  warning: "⚠️", rotating_light: "🚨", no_entry: "⛔", no_entry_sign: "🚫", question: "❓",
  exclamation: "❗", heavy_exclamation_mark: "❗", bangbang: "‼️", red_circle: "🔴",
  large_green_circle: "🟢", large_yellow_circle: "🟡", large_blue_circle: "🔵", white_circle: "⚪",
  arrow_right: "➡️", arrow_left: "⬅️", arrow_up: "⬆️", arrow_down: "⬇️", heavy_plus_sign: "➕",
  chart_with_upwards_trend: "📈", chart_with_downwards_trend: "📉", bar_chart: "📊", memo: "📝",
  page_facing_up: "📄", calendar: "📅", spiral_calendar_pad: "🗓️", link: "🔗", lock: "🔒", key: "🔑",
  moneybag: "💰", dollar: "💵", ticket: "🎫", pushpin: "📌", mag: "🔍", gear: "⚙️",
  hammer_and_wrench: "🛠️", wrench: "🔧", bug: "🐛", construction: "🚧", stopwatch: "⏱️",
  alarm_clock: "⏰", hourglass: "⌛", hourglass_flowing_sand: "⏳", headphones: "🎧", phone: "📞",
  email: "📧", envelope: "✉️", books: "📚", coffee: "☕", beers: "🍻", champagne: "🍾", stew: "🍲",
  movie_camera: "🎥", camera: "📷", video_camera: "📹", iphone: "📱", computer: "💻", robot_face: "🤖",
  speech_balloon: "💬", thought_balloon: "💭", alert: "🚨",
};

const NUMBERS: Record<string, string> = {
  zero: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8",
  nine: "9", keycap_ten: "10",
};

/** ":pray:" → "🙏", ":one:" → "1.", an unknown code → nothing. A code needs
 * a non-word before it, so times ("10:30:45") and URLs stay as they are. */
export function slackEmoji(t: string): string {
  return t
    .replace(/:skin-tone-\d:/g, "")
    .replace(/(?<![\w:/]):([a-z0-9_+'-]{2,40}):(?![\w/])/g, (_m, code: string) => {
      if (code in NUMBERS) return `${NUMBERS[code]}.`;
      return EMOJI[code] ?? "";
    });
}
