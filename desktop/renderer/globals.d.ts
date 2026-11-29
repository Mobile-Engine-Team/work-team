export {};

declare module "@composer-icons/*.png" {
  const src: string;
  export default src;
}

declare module "react" {
  interface CSSProperties extends React.CSSProperties {
    [key: `--${string}`]: string | number | undefined;
  }
}
