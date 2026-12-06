import { createDb } from './db';
import { createApp } from './app';

const PORT = Number(process.env.PORT || 4000);
const db = createDb();
const app = createApp(db);

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Pulse backend running on http://0.0.0.0:${PORT}`);
});
