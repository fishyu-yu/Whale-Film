import { render } from 'preact';
import './styles/base.css';
import './styles/detail.css';
import './styles/reader.css';
import { App } from './app.js';
import { store } from './store.js';
import { readPageRoute } from '@yingji/shared';

store.start();
/* Body classes drive layout offsets; set them before the first paint so the
   page never shifts once the route effect runs. */
{
  const { state } = readPageRoute(location.href);
  document.body.classList.toggle('media-page', state.media !== 'movie');
  document.body.classList.toggle('comic-home', state.media !== 'movie' && state.view === 'discover' && !state.q.trim() && !state.genre);
  document.body.classList.toggle('subpage', state.media === 'movie' && !(state.view === 'discover' && !state.q.trim()));
}
document.body.classList.remove('boot');
render(<App />, document.getElementById('app')!);
