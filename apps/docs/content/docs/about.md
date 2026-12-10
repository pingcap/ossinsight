---
sidebar_position: 1
title: About OSS Insight
description: OSS Insight analyzed public GitHub activity from 2022 to 2026. The live service shut down on December 4, 2026, and its data is available to download.
hide_title: true
---

<h1 align="center">About OSS Insight</h1>

OSS Insight was a free tool for exploring open source activity on GitHub. PingCAP built it on TiDB Cloud and ran it from 2022 until December 4, 2026, when the live service shut down. By then it had analyzed more than 12 billion GitHub events, going back to 2011, for over a million visitors.

The analytics pages, the GitHub Data Explorer and the public API are no longer available, and links to them now lead to the home page. The data behind them is published for anyone to download.

## Download the data

The data, up to November 30, 2026, is published as Parquet files under the ODC-BY 1.0 license:

- [GitHub events](https://huggingface.co/datasets/ossinsight/github-events): public GitHub events since 2011, 303 GB
- [Repositories](https://huggingface.co/datasets/ossinsight/github-repos), with their languages and topics, 33 GB
- [Accounts](https://huggingface.co/datasets/ossinsight/github-users), reduced to a few public fields, 2.7 GB
- [Aggregate tables](https://huggingface.co/datasets/ossinsight/ossinsight-aggregates), including the collections, 8.4 GB

Each dataset is also mirrored on the Internet Archive. The [data page](https://ossinsight.io/data) links to every copy and lists the known gaps: event data after May 24, 2025 is incomplete because GitHub changed its public events feed.

## What OSS Insight did

<div align="center">
<iframe width="560" height="315" src="https://www.youtube.com/embed/6ofDBgXh4So" title="OSS Insight: Easiest New Way to Analyze Open Source Software" frameborder="0" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
</div>

### GitHub Data Explorer

You could ask a question in plain English, such as "Where are the contributors to kubernetes/kubernetes from?", and the Data Explorer turned it into SQL with Chat2Query, a GPT-powered SQL generator in TiDB Cloud, ran it against the full event history and charted the result.

<div align="center">
<iframe width="560" height="315" src="https://www.youtube.com/embed/rZZfgOJ-quI" title="Data Explorer: Discover insights in GitHub data with GPT-generated SQL." frameborder="0" allow="accelerometer; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>
</div>

### Collections and rankings

Collections were curated lists of repositories in one technical field, such as web frameworks or open source databases, ranked every month by stars, pull requests and issues. Anyone could add a collection with a pull request. The lists are part of the aggregate dataset.

<div align="center">
  <img src="/img/screenshots/homepage-collection.png" alt="A collection ranking page" height="500" />
</div>

### Repository analytics

For any public repository, OSS Insight showed the history of stars, forks, issues, commits and pull requests, its contributors and languages, how long issues and pull requests stayed open, and where stargazers and contributors came from by country and company. Two repositories could be compared side by side on the same metrics. An [archived copy of the TiDB page](https://web.archive.org/web/20261122190523/https://ossinsight.io/analyze/pingcap/tidb) on the Wayback Machine shows what this looked like.

<div align="center">
  <img src="/img/screenshots/homepage-repository.png" alt="A repository analytics page" height="500" />
</div>

### Developer analytics

For any GitHub user, OSS Insight showed stars, most used languages, commits, pull requests, code reviews and issues over time, and when in the day and week they contributed.

<div align="center">
  <img src="/img/screenshots/homepage-developer.png" alt="A developer analytics page" height="500" />
</div>

### Reports

The team also published analyses of technical fields, each with the SQL behind every chart. They remain on the blog, for example:

- [Deep Insight Into Open Source Databases](/blog/deep-insight-into-open-source-databases)
- [JavaScript Framework Repos Landscape 2021](/blog/deep-insight-into-js-framework-2021)
- [Web Framework Repos Landscape 2021](/blog/deep-insight-into-web-framework-2021)

## Still available

- [Blog](/blog), including the [shutdown announcement](/blog/ossinsight-is-shutting-down)
- [FAQ](/docs/faq): where the data came from and why counts can differ from GitHub
- [Source code](https://github.com/pingcap/ossinsight) on GitHub, under the Apache 2.0 license
- [@OSSInsight](https://x.com/OSSInsight) on X
