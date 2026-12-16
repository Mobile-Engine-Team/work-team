import './css/TakeoverOverlay.css';
import takeoverStart from './assets/browserStatus/takeover-start-icon.svg';

interface ManualTakeoverButtonProps {
    onTakeover: () => void;
    pending?: boolean;
}

export const ManualTakeoverButton = ({onTakeover, pending = false}: ManualTakeoverButtonProps) => (
    <button type="button" id="floating-lock-btn-locked" className="floating-lock-btn locked" data-browser-control
        onClick={onTakeover} disabled={pending} title="手动接管" aria-label="手动接管">
        <div className="lock-icon-inner">
            {/* <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2" fill="none"/>
                <path d="M9 9L16 11L11 16Z" fill="currentColor" stroke="none"/>
            </svg> */}
            <img src={takeoverStart} alt="" aria-hidden="true" />
        </div>
        <span className="lock-text">手动接管</span>
    </button>
);
