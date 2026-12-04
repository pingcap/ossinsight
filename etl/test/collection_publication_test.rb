require 'minitest/autorun'
require 'minitest/mock'
require 'action_view'
require_relative '../lib/tweet_collection'

class CollectionPublicationTest < Minitest::Test
  def publication_steps(visibility)
    steps = []
    publisher = TweetCollection.allocate
    publisher.define_singleton_method(:publishable?) { visibility.shift }
    publisher.define_singleton_method(:text) do
      steps << :text
      'Collection summary'
    end
    publisher.define_singleton_method(:generate_img) do
      steps << :image
      'image'
    end
    client = Object.new
    client.define_singleton_method(:update_with_media) { |message, image| steps << [message, image] }
    publisher.stub(:client, client) { publisher.tweet! }
    steps
  end

  def test_private_collection_never_reaches_content_generation
    assert_empty publication_steps([false])
  end

  def test_visibility_change_during_text_generation_stops_image_request
    assert_equal [:text], publication_steps([true, false])
  end

  def test_visibility_change_during_rendering_stops_publication
    assert_equal [:text, :image], publication_steps([true, true, false])
  end

  def test_public_collection_reaches_the_publisher
    assert_equal [:text, :image, ['Collection summary', 'image']], publication_steps([true, true, true])
  end
end
