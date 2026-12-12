import {createApp} from './app.mjs';
// Production adapters must be explicitly wired before authenticated features deploy.
export default {fetch:request=>createApp()(request)};
