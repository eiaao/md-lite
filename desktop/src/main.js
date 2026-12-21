import { mount } from 'svelte';
import './styles.css';
import App from './components/App.svelte';
import { createPlatform, isTauri } from './platform.js';
import { Workbench } from './lib/workbench.svelte.js';
import { PaneView } from './lib/view.svelte.js';

const platform = createPlatform();
const workbench = new Workbench(platform);
const view = new PaneView(workbench);
workbench.view = view;

mount(App, { target: document.body, context: new Map([['wb', workbench], ['view', view]]) });

// The browser preview exposes the model so end-to-end tests can drive and inspect it.
if (!isTauri) window.mdlite = { workbench, view, platform };
