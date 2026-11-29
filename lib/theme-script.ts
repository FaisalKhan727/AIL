/** Runs before first paint (inline in <head>) so dark mode doesn't flash. */
export const THEME_SCRIPT = `try{var t=localStorage.getItem('vigilo-theme');if(t==='dark'||(t==='system'&&matchMedia('(prefers-color-scheme: dark)').matches))document.documentElement.classList.add('dark')}catch(e){}`;
