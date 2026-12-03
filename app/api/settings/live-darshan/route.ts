import { NextRequest } from 'next/server';
import { getSettingConfig, postSetting } from '@/server/backend/settingsRoute';

/** GET /api/settings/live-darshan */
export function GET() {
  return getSettingConfig('getLiveDarshanConfig');
}

/** POST /api/settings/live-darshan — { value: youtubeUrl } */
export function POST(req: NextRequest) {
  return postSetting(req, (body) =>
    body.value === undefined || body.value === null
      ? { error: 'YouTube URL value is required' }
      : { key: 'YOUTUBE_LIVE_URL' }
  );
}
