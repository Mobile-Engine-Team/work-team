import {useEffect, useState} from 'react';
import './css/screenShare.css'
export const ThinkingMessage = ({id}: {id: string}) => {
    const [message, setMessage] = useState('');
    const [visible, setVisible] = useState(false);

    useEffect(() => {
        let timeoutId: number | NodeJS.Timeout;
        // 主进程广播所有会话消息，此处按 windowId 隔离当前浏览器。
        const unsubOnThinkingMessage = window.electronAPIBrower?.onThinkingMessage?.((windowId:string,message:string) => {
            if(windowId!==id){
                return
            }
            setMessage(message);
            setVisible(true);

            // 新消息重置展示时长，避免连续消息被旧定时器提前隐藏。
            clearTimeout(timeoutId as number);
            timeoutId = setTimeout(() => {
                setVisible(false);
                // 等待淡出动画完成后再清空内容
                setTimeout(() => setMessage(''), 300);
            }, 10000);

        });

        return () => {
            if (typeof unsubOnThinkingMessage === 'function') unsubOnThinkingMessage();
            clearTimeout(timeoutId as number);
        };
    }, [id]);

    if (!visible && !message) return null;

    return (
        <div className={`thinking-message ${visible ? 'visible' : ''}`}>
            {message}
        </div>
    );
};
