import { Composition } from "remotion";
import { Drummer, FPS } from "./Drummer";
import { Drummer3D } from "./Drummer3D";
import events from "../public/events.json";

export const Root = () => (
  <>
    <Composition
      id="Drummer"
      component={Drummer}
      durationInFrames={Math.ceil(events.duration * FPS)}
      fps={FPS}
      width={1080}
      height={1920}
      defaultProps={{ yaw: 45 }}
    />
    <Composition
      id="Drummer3D"
      component={Drummer3D}
      durationInFrames={Math.ceil(events.duration * FPS)}
      fps={FPS}
      width={1080}
      height={1920}
      defaultProps={{ title: "Sound check" }}
    />
  </>
);
