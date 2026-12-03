import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderBar } from '../lib/compose';
import { retiredWithoutSnapshotText } from '../lib/widget-request';

const images = {
  dark: renderBar('dark', retiredWithoutSnapshotText()).toString('base64'),
  light: renderBar('light', retiredWithoutSnapshotText()).toString('base64'),
};
writeFileSync(resolve(__dirname, '../lib/retired-notice.json'), JSON.stringify(images, null, 2) + '\n');
