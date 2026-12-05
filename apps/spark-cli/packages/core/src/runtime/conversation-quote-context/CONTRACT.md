# Conversation quote context

Only registers the existing model boundary of `withConversationQuotes`; it does not change input persistence or the Bot delivery path.

- A quote is attached as material, and is not mixed into the canonical body or parsed as a control command.
- A quote can carry a user comment `comment` and a sub-agent source `agent`; when the comment is non-empty, one sentence is appended to say that the comment is the user's request about that passage of the original, and with no comment the output is unchanged.
- Bot identity, message order and native mention positions are used to decide attribution; a display name cannot grant execute or send permission.
- Ordinary final answers are still delivered automatically by the Host; no ReplyToChannel guidance is injected and no quote is sent by default.
- The function does not modify the incoming array and metadata, and owns no mutable session state or external IO.
