import React from 'react';
import '@/app/index.css';
import ReactDOM from 'react-dom/client';
import { BrowserApp } from './BrowserAppSingle';
import './css/index.css';

type BrowserErrorBoundaryState = {
    error: Error | null;
};

/** 捕获 browser.html 的渲染异常，避免独立 WebContentsView 白屏。 */
class BrowserErrorBoundary extends React.Component<React.PropsWithChildren, BrowserErrorBoundaryState> {
    state: BrowserErrorBoundaryState = {
        error: null,
    };

    static getDerivedStateFromError(error: Error) {
        return { error };
    }

    componentDidCatch(error: Error, errorInfo: React.ErrorInfo) {
        console.error('[chat:InnerBrowser] Browser render failed:', error, errorInfo);
    }

    render() {
        if (this.state.error) {
            // browser.html 运行在独立 WebContentsView 中，渲染异常时显示错误信息，避免整块白屏。
            return (
                <div className="browser-render-error">
                    <h1>Browser render failed</h1>
                    <pre>{this.state.error.message}</pre>
                </div>
            );
        }

        return this.props.children;
    }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <BrowserErrorBoundary>
        <BrowserApp />
    </BrowserErrorBoundary>
);
