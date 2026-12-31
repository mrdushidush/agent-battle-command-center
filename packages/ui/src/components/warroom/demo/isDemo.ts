/** True when the app was opened with ?demo: no server, a replay of a real run */
export const isDemo = () => new URLSearchParams(window.location.search).has('demo');
