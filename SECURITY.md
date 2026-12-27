# Security

Please do not report a security problem in a public issue. Open the **Security** tab of this repository and choose **Report a vulnerability**. Only the maintainers can read it.

Say which version you use, what somebody could do, and how to see it happen. Leave out real secrets and code that you may not share.

Fixes go into the newest version.

Hotpaint runs only on your computer and only during development. These are of special interest:

- something that gets a prompt, a command, file contents or a path out of a hook
- a website or another user of the computer that reaches the local server
- `init`, `remove` or `review` changing or running something that they should not
- code of Hotpaint in a production build

What Hotpaint reads and keeps, and what other programs on your computer can see, is described under [Privacy](https://hotpaint.dev/docs/reference/privacy).
