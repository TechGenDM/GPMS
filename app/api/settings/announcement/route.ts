import { NextRequest } from 'next/server';
import { getSettingConfig, postSetting } from '@/server/backend/settingsRoute';

/** GET /api/settings/announcement */
export function GET() {
  return getSettingConfig('getAnnouncementConfig');
}

/** POST /api/settings/announcement — { value: JSON string } */
export function POST(req: NextRequest) {
  return postSetting(req, (body) =>
    body.value === undefined || body.value === null
      ? { error: 'Announcement value is required' }
      : { key: 'PUBLIC_ANNOUNCEMENT' }
  );
}
