import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { contract } from "./contract";
import { readAudio } from "./read";

export default experimental_defineHostEntry({
  contract,
  handlers: { readAudio },
});
