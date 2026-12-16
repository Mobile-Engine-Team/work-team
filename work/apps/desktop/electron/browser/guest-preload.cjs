const {ipcRenderer} = require('electron');

if (process.isMainFrame) {
    const observer = new PerformanceObserver(list => {
        if (!list.getEntries().some(entry => entry.name === 'first-contentful-paint')) return;
        observer.disconnect();
        ipcRenderer.sendToHost('first-contentful-paint', location.href, document.querySelector('link[rel~="icon"]')?.href);
    });
    observer.observe({type: 'paint', buffered: true});
}
