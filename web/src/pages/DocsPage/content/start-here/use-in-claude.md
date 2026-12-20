---
title: Use 2anki inside Claude or ChatGPT
description: Connect the 2anki MCP server and build Anki decks straight from a conversation.
---

2anki runs as an MCP connector, so an AI assistant can build your Anki decks for you. Paste lecture notes into a conversation, ask for flashcards, and get a download link for a ready `.apkg`, without leaving the chat.

**The connector is open to every signed-in account.** Sign in at [2anki.net](https://2anki.net/), add the connector, and approve the consent screen once. Free accounts keep their monthly card limit; paid plans have no monthly card limit, and photos draw on your AI credits.

## Connect to Claude

2anki is listed in Claude's connector directory, so there is no server address to copy.

<figure>
  <iframe
    srcdoc="<style>html,body{margin:0;height:100%;overflow:hidden}a,img{display:block;width:100%;height:100%}img{object-fit:cover}a:focus-visible{outline:3px solid #fff;outline-offset:-3px}</style><a href='https://www.youtube.com/embed/XKSDJBa8zas?autoplay=1'><img src='/docs-assets/claude-video-thumbnail.jpg' alt='Play video'></a>"
    title="2anki: how to teach claude.ai to make Anki flashcards"
    allow="autoplay *; fullscreen *; encrypted-media *; picture-in-picture *; clipboard-write *"
    allowfullscreen
    width="100%"
    style="aspect-ratio: 16 / 9; border: 0; border-radius: var(--radius-md);"
  ></iframe>
</figure>

<ol class="steps">
<li>

**Find 2anki.** Open [2anki in Claude's connector directory](https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35), or search the directory for "Anki".

</li>
<li>

**Connect.** Connect 2anki from its listing.

</li>
<li>

**Sign in.** Claude opens a 2anki sign-in and consent screen. Approve it once; the connection persists across conversations.

</li>
<li>

**Use it.** In any conversation, ask Claude to make flashcards, such as "turn these notes into an Anki deck". Claude calls 2anki and replies with a download link for the `.apkg`.

</li>
</ol>

**Using an MCP client other than Claude or ChatGPT?** Add `https://2anki.net/mcp` as a custom connector or remote MCP server; it signs in with OAuth. The [MCP connector reference](/documentation/reference/mcp/) lists the tools and limits.

## Connect to ChatGPT

2anki is listed in ChatGPT's plugin directory, so there is no server address to copy.

<ol class="steps">
<li>

**Find 2anki.** Open [2anki in ChatGPT's plugin directory](https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe), or search the plugin directory for "2anki".

</li>
<li>

**Connect.** Connect 2anki from its listing.

</li>
<li>

**Sign in.** ChatGPT opens the 2anki sign-in and consent screen. Approve it once.

</li>
<li>

**Use it.** In a chat, ask ChatGPT to use 2anki, such as "use 2anki to turn these notes into an Anki deck". The reply has a download link for the `.apkg`.

</li>
</ol>

## What the assistant can do

- Turn pasted text, notes, or a document summary into a finished deck with a download link
- Convert a photo of handwritten notes, a textbook page, or a slide into cards
- Choose note types (Basic, reversed, cloze) and card options, including subdecks
- Preview a deck's cards before you download
- List the decks you've already created

Free accounts keep their normal monthly card limit; paid plans have no monthly card limit, and photos draw on your AI credits, the same [plans and limits](/documentation/reference/plans/) as the web app.

## If something fails

- If the sign-in loops or the assistant reports it can't authenticate, make sure you're signed in at [2anki.net](https://2anki.net/), then connect 2anki again: in Claude from [its directory listing](https://claude.ai/directory/ea082a6a-58ae-49d8-a8f2-c3d72fa8af35), in ChatGPT from [its plugin listing](https://chatgpt.com/plugins/plugin_asdk_app_6ade511a47408191aa79055227166afe), in other clients by adding the connector again.
- If the connection stops working, disconnect 2anki in your assistant's connector settings, then connect it again to re-run the sign-in.
- Anything else: email [support@2anki.net](mailto:support@2anki.net).
